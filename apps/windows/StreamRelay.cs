using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using Microsoft.Web.WebView2.Core;

namespace KibangouTVDesktop
{
    /// <summary>
    /// Lecture directe des films depuis le PC, sans proxy serveur.
    /// Le CDN des films (hakunaymatata / aoneroom) refuse les IP de datacenter : Cloudflare
    /// répond 427 et Render 426. Il accepte l'IP de l'utilisateur si la requête porte le
    /// Referer https://themoviebox.xyz/, qu'un navigateur ne peut pas envoyer. L'app intercepte
    /// donc les requêtes /api/stream du site et va chercher ces flux elle-même. Les autres flux
    /// (live, IPTV) continuent de passer par le proxy.
    /// </summary>
    static class StreamRelay
    {
        public const string UriFilter = "*/api/stream*";

        const string ChromeUa =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
        const string DefaultReferer = "https://themoviebox.xyz/";

        // WebView2 lit le flux de réponse sur le thread UI : on renvoie des tranches déjà en
        // mémoire plutôt qu'un flux réseau ouvert. Le lecteur redemande la suite (réponses 206).
        const long ChunkBytes = 4L * 1024 * 1024;

        static readonly string[] DirectHosts = { "hakunaymatata.com", "aoneroom.com", "themoviebox.xyz" };
        static readonly Regex TokenField = new Regex("\"([A-Za-z-]+)\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"");
        static readonly Regex OpenRange = new Regex(@"^bytes=(\d+)-(\d*)$", RegexOptions.IgnoreCase);
        static readonly Regex SuffixRange = new Regex(@"^bytes=-(\d+)$", RegexOptions.IgnoreCase);
        static readonly Regex TotalLength = new Regex(@"/(\d+)\s*$");

        public sealed class Target
        {
            public string Url;
            public Dictionary<string, string> Headers;
        }

        public static void ConfigureNetworking()
        {
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
            try { ServicePointManager.SecurityProtocol |= (SecurityProtocolType)12288; } catch (Exception) { }
            ServicePointManager.DefaultConnectionLimit = Math.Max(ServicePointManager.DefaultConnectionLimit, 16);
            ServicePointManager.Expect100Continue = false;
        }

        /// <summary>Cible directe si l'URL est un flux /api/stream d'un CDN pris en charge, sinon null.</summary>
        public static Target Resolve(string rawUrl)
        {
            Uri uri;
            if (!Uri.TryCreate(rawUrl, UriKind.Absolute, out uri)) return null;
            string path = uri.AbsolutePath;
            if (!path.StartsWith("/api/stream", StringComparison.Ordinal)) return null;

            Dictionary<string, string> query = ParseQuery(uri.Query);
            string targetUrl;
            if (!query.TryGetValue("u", out targetUrl)) query.TryGetValue("url", out targetUrl);
            if (string.IsNullOrEmpty(targetUrl) || !IsDirectHost(targetUrl)) return null;

            var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            headers["User-Agent"] = ChromeUa;
            headers["Accept"] = "*/*";
            headers["Accept-Language"] = "fr-FR,fr;q=0.9,en;q=0.8";
            headers["Referer"] = DefaultReferer;

            string code;
            if (!query.TryGetValue("h", out code))
            {
                int i = path.IndexOf("/h_", StringComparison.Ordinal);
                if (i >= 0) code = path.Substring(i + 3).Split('/')[0];
            }
            if (!string.IsNullOrEmpty(code)) MergeToken(headers, code);

            return new Target { Url = targetUrl, Headers = headers };
        }

        /// <summary>Récupère le flux au CDN et le rend au WebView sous forme de réponse.</summary>
        public static async Task<CoreWebView2WebResourceResponse> FetchAsync(
            CoreWebView2Environment env, CoreWebView2WebResourceRequest request, Target target)
        {
            bool head = string.Equals(request.Method, "HEAD", StringComparison.OrdinalIgnoreCase);
            string origin = GetHeader(request.Headers, "Origin");

            var upstream = (HttpWebRequest)WebRequest.Create(target.Url);
            upstream.Method = "GET";
            upstream.AllowAutoRedirect = true;
            upstream.AutomaticDecompression = DecompressionMethods.None;
            upstream.Timeout = 30000;
            upstream.ReadWriteTimeout = 30000;
            ApplyHeaders(upstream, target.Headers);
            if (head) upstream.AddRange(0L, 0L);
            else ApplyRange(upstream, GetHeader(request.Headers, "Range"));

            HttpWebResponse response;
            try
            {
                response = (HttpWebResponse)await upstream.GetResponseAsync();
            }
            catch (WebException ex)
            {
                response = ex.Response as HttpWebResponse;
                if (response == null)
                {
                    return Build(env, 502, "Bad Gateway", "text/plain", origin, null,
                        new MemoryStream(Encoding.UTF8.GetBytes("Flux indisponible")));
                }
            }

            using (response)
            {
                int status = (int)response.StatusCode;
                string contentType = string.IsNullOrEmpty(response.ContentType) ? "application/octet-stream" : response.ContentType;
                string contentRange = response.Headers["Content-Range"];
                string acceptRanges = response.Headers["Accept-Ranges"];
                var extra = new StringBuilder();
                if (!string.IsNullOrEmpty(acceptRanges)) extra.Append("Accept-Ranges: ").Append(acceptRanges).Append("\r\n");

                if (head)
                {
                    string total = TotalFromRange(contentRange) ?? response.Headers["Content-Length"];
                    if (!string.IsNullOrEmpty(total)) extra.Append("Content-Length: ").Append(total).Append("\r\n");
                    int headStatus = status == 206 ? 200 : status;
                    return Build(env, headStatus, Reason(headStatus, null), contentType, origin, extra.ToString(), new MemoryStream());
                }

                var body = new MemoryStream();
                using (Stream s = response.GetResponseStream())
                {
                    await s.CopyToAsync(body);
                }
                body.Position = 0;
                if (!string.IsNullOrEmpty(contentRange)) extra.Append("Content-Range: ").Append(contentRange).Append("\r\n");
                extra.Append("Content-Length: ").Append(body.Length).Append("\r\n");
                return Build(env, status, Reason(status, response.StatusDescription), contentType, origin, extra.ToString(), body);
            }
        }

        static bool IsDirectHost(string url)
        {
            Uri target;
            if (!Uri.TryCreate(url, UriKind.Absolute, out target)) return false;
            if (target.Scheme != Uri.UriSchemeHttps && target.Scheme != Uri.UriSchemeHttp) return false;
            string host = target.Host.ToLowerInvariant();
            foreach (string h in DirectHosts)
            {
                if (host == h || host.EndsWith("." + h, StringComparison.Ordinal)) return true;
            }
            return false;
        }

        static Dictionary<string, string> ParseQuery(string query)
        {
            var result = new Dictionary<string, string>(StringComparer.Ordinal);
            if (string.IsNullOrEmpty(query)) return result;
            foreach (string pair in query.TrimStart('?').Split('&'))
            {
                if (pair.Length == 0) continue;
                int eq = pair.IndexOf('=');
                string key = Uri.UnescapeDataString(eq >= 0 ? pair.Substring(0, eq) : pair);
                string value = eq >= 0 ? Uri.UnescapeDataString(pair.Substring(eq + 1)) : "";
                if (!result.ContainsKey(key)) result[key] = value;
            }
            return result;
        }

        // Le jeton h_ porte les en-têtes attendus par le CDN, encodés en JSON base64url.
        static void MergeToken(Dictionary<string, string> headers, string code)
        {
            string json;
            try
            {
                string b64 = code.Replace('-', '+').Replace('_', '/');
                b64 += new string('=', (4 - b64.Length % 4) % 4);
                json = Encoding.UTF8.GetString(Convert.FromBase64String(b64));
            }
            catch (FormatException)
            {
                return;
            }
            foreach (Match m in TokenField.Matches(json))
            {
                string name = CanonicalHeader(m.Groups[1].Value);
                if (name == null) continue;
                string value;
                try { value = Regex.Unescape(m.Groups[2].Value); }
                catch (ArgumentException) { continue; }
                if (value.IndexOf('\r') >= 0 || value.IndexOf('\n') >= 0) continue;
                headers[name] = value;
            }
        }

        static string CanonicalHeader(string name)
        {
            switch (name.ToLowerInvariant())
            {
                case "referer": return "Referer";
                case "origin": return "Origin";
                case "user-agent": return "User-Agent";
                case "cookie": return "Cookie";
                case "accept": return "Accept";
                case "accept-language": return "Accept-Language";
                case "x-requested-with": return "X-Requested-With";
                default: return null;
            }
        }

        static void ApplyHeaders(HttpWebRequest upstream, Dictionary<string, string> headers)
        {
            foreach (KeyValuePair<string, string> h in headers)
            {
                switch (h.Key.ToLowerInvariant())
                {
                    case "user-agent": upstream.UserAgent = h.Value; break;
                    case "referer": upstream.Referer = h.Value; break;
                    case "accept": upstream.Accept = h.Value; break;
                    default: upstream.Headers[h.Key] = h.Value; break;
                }
            }
        }

        static void ApplyRange(HttpWebRequest upstream, string range)
        {
            string r = range == null ? "" : range.Trim();
            Match open = OpenRange.Match(r);
            if (open.Success)
            {
                long start = long.Parse(open.Groups[1].Value);
                long end = start + ChunkBytes - 1;
                if (open.Groups[2].Value.Length > 0) end = Math.Min(end, long.Parse(open.Groups[2].Value));
                upstream.AddRange(start, Math.Max(start, end));
                return;
            }
            Match suffix = SuffixRange.Match(r);
            if (suffix.Success)
            {
                upstream.AddRange(-Math.Min(long.Parse(suffix.Groups[1].Value), ChunkBytes));
                return;
            }
            upstream.AddRange(0L, ChunkBytes - 1);
        }

        static string GetHeader(CoreWebView2HttpRequestHeaders headers, string name)
        {
            try { return headers.Contains(name) ? headers.GetHeader(name) : null; }
            catch (ArgumentException) { return null; }
        }

        static string TotalFromRange(string contentRange)
        {
            if (string.IsNullOrEmpty(contentRange)) return null;
            Match m = TotalLength.Match(contentRange);
            return m.Success ? m.Groups[1].Value : null;
        }

        static string Reason(int status, string description)
        {
            if (!string.IsNullOrEmpty(description)) return description;
            if (status == 206) return "Partial Content";
            return status < 400 ? "OK" : "Error";
        }

        static CoreWebView2WebResourceResponse Build(CoreWebView2Environment env, int status, string reason,
            string contentType, string origin, string extraHeaders, Stream body)
        {
            var headers = new StringBuilder();
            headers.Append("Content-Type: ").Append(contentType).Append("\r\n");
            headers.Append("Cache-Control: no-store\r\n");
            if (!string.IsNullOrEmpty(origin) && origin != "null")
            {
                headers.Append("Access-Control-Allow-Origin: ").Append(origin).Append("\r\n");
                headers.Append("Access-Control-Allow-Credentials: true\r\n");
                headers.Append("Vary: Origin\r\n");
            }
            else
            {
                headers.Append("Access-Control-Allow-Origin: *\r\n");
            }
            headers.Append("Access-Control-Expose-Headers: Content-Range, Content-Length, Accept-Ranges, Content-Type\r\n");
            if (extraHeaders != null) headers.Append(extraHeaders);
            return env.CreateWebResourceResponse(body, status, reason, headers.ToString().TrimEnd());
        }
    }
}
