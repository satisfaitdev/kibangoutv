package com.kibangoutv.mobile;

import android.net.Uri;
import android.util.Base64;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import java.io.ByteArrayInputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import org.json.JSONObject;

/**
 * Lecture directe des films depuis l'appareil, sans proxy serveur.
 *
 * Le CDN des films (hakunaymatata / aoneroom) refuse les IP de datacenter : Cloudflare
 * répond 427 et Render 426. Il accepte l'IP de l'utilisateur si la requête porte le
 * Referer https://themoviebox.xyz/, qu'une page web ne peut pas envoyer. Le WebView
 * intercepte donc les requêtes /api/stream du site et va chercher ces flux lui-même.
 * Les autres flux (live, IPTV) continuent de passer par le proxy.
 */
final class StreamRelay {
    private static final String CHROME_UA =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
    private static final String DEFAULT_REFERER = "https://themoviebox.xyz/";
    private static final String[] DIRECT_HOSTS = { "hakunaymatata.com", "aoneroom.com", "themoviebox.xyz" };
    private static final String[] TOKEN_HEADERS = {
        "Referer", "Origin", "User-Agent", "Cookie", "Accept", "Accept-Language", "X-Requested-With"
    };

    private StreamRelay() {}

    /** Réponse directe pour un flux /api/stream d'un CDN pris en charge, sinon null (requête normale). */
    static WebResourceResponse intercept(WebResourceRequest request) {
        String method = request.getMethod();
        if (!"GET".equalsIgnoreCase(method) && !"HEAD".equalsIgnoreCase(method)) return null;
        Uri uri = request.getUrl();
        String path = uri.getPath();
        if (path == null || !path.startsWith("/api/stream")) return null;

        String target = uri.getQueryParameter("u");
        if (target == null || target.isEmpty()) target = uri.getQueryParameter("url");
        if (target == null || !isDirectHost(target)) return null;

        Map<String, String> headers = new HashMap<>();
        headers.put("User-Agent", CHROME_UA);
        headers.put("Accept", "*/*");
        headers.put("Accept-Language", "fr-FR,fr;q=0.9,en;q=0.8");
        headers.put("Referer", DEFAULT_REFERER);

        String code = uri.getQueryParameter("h");
        if (code == null) {
            int i = path.indexOf("/h_");
            if (i >= 0) code = path.substring(i + 3).split("/")[0];
        }
        if (code != null && !code.isEmpty()) mergeToken(headers, code);

        try {
            return fetch(target, headers, request, "HEAD".equalsIgnoreCase(method));
        } catch (IOException e) {
            // En cas d'échec, la requête part vers le proxy comme avant.
            return null;
        }
    }

    private static WebResourceResponse fetch(String target, Map<String, String> headers,
            WebResourceRequest request, boolean head) throws IOException {
        HttpURLConnection conn = (HttpURLConnection) new URL(target).openConnection();
        conn.setInstanceFollowRedirects(true);
        conn.setConnectTimeout(15000);
        conn.setReadTimeout(30000);
        for (Map.Entry<String, String> h : headers.entrySet()) conn.setRequestProperty(h.getKey(), h.getValue());

        String range = findHeader(request.getRequestHeaders(), "Range");
        if (head) conn.setRequestProperty("Range", "bytes=0-0");
        else if (range != null && !range.isEmpty()) conn.setRequestProperty("Range", range);

        int status = conn.getResponseCode();
        String contentType = conn.getContentType();
        if (contentType == null || contentType.isEmpty()) contentType = "application/octet-stream";
        String mime = contentType.split(";")[0].trim();

        Map<String, String> out = new HashMap<>();
        out.put("Cache-Control", "no-store");
        String origin = findHeader(request.getRequestHeaders(), "Origin");
        if (origin != null && !origin.isEmpty() && !"null".equals(origin)) {
            out.put("Access-Control-Allow-Origin", origin);
            out.put("Access-Control-Allow-Credentials", "true");
            out.put("Vary", "Origin");
        } else {
            out.put("Access-Control-Allow-Origin", "*");
        }
        out.put("Access-Control-Expose-Headers", "Content-Range, Content-Length, Accept-Ranges, Content-Type");
        String acceptRanges = conn.getHeaderField("Accept-Ranges");
        out.put("Accept-Ranges", acceptRanges != null ? acceptRanges : "bytes");
        String contentRange = conn.getHeaderField("Content-Range");

        if (head) {
            String total = totalFromRange(contentRange);
            if (total == null) total = conn.getHeaderField("Content-Length");
            if (total != null) out.put("Content-Length", total);
            conn.disconnect();
            int headStatus = status == 206 ? 200 : status;
            return new WebResourceResponse(mime, null, headStatus, reason(headStatus),
                out, new ByteArrayInputStream(new byte[0]));
        }

        if (contentRange != null) out.put("Content-Range", contentRange);
        String length = conn.getHeaderField("Content-Length");
        if (length != null) out.put("Content-Length", length);

        InputStream body = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
        if (body == null) body = new ByteArrayInputStream(new byte[0]);
        return new WebResourceResponse(mime, null, status, reason(status), out, new DisconnectingStream(body, conn));
    }

    private static boolean isDirectHost(String url) {
        Uri target = Uri.parse(url);
        String scheme = target.getScheme();
        String host = target.getHost();
        if (host == null || scheme == null) return false;
        if (!"https".equalsIgnoreCase(scheme) && !"http".equalsIgnoreCase(scheme)) return false;
        host = host.toLowerCase(Locale.ROOT);
        for (String h : DIRECT_HOSTS) {
            if (host.equals(h) || host.endsWith("." + h)) return true;
        }
        return false;
    }

    // Le jeton h_ porte les en-têtes attendus par le CDN, encodés en JSON base64url.
    private static void mergeToken(Map<String, String> headers, String code) {
        JSONObject json;
        try {
            byte[] raw = Base64.decode(code, Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP);
            json = new JSONObject(new String(raw, StandardCharsets.UTF_8));
        } catch (Exception e) {
            return;
        }
        for (String name : TOKEN_HEADERS) {
            String value = optCaseInsensitive(json, name);
            if (value == null || value.isEmpty() || value.indexOf('\r') >= 0 || value.indexOf('\n') >= 0) continue;
            headers.put(name, value);
        }
    }

    private static String optCaseInsensitive(JSONObject json, String name) {
        java.util.Iterator<String> keys = json.keys();
        while (keys.hasNext()) {
            String k = keys.next();
            if (k.equalsIgnoreCase(name)) {
                Object v = json.opt(k);
                return v instanceof String ? (String) v : null;
            }
        }
        return null;
    }

    private static String findHeader(Map<String, String> headers, String name) {
        if (headers == null) return null;
        for (Map.Entry<String, String> h : headers.entrySet()) {
            if (h.getKey() != null && h.getKey().equalsIgnoreCase(name)) return h.getValue();
        }
        return null;
    }

    private static String totalFromRange(String contentRange) {
        if (contentRange == null) return null;
        int slash = contentRange.lastIndexOf('/');
        if (slash < 0) return null;
        String total = contentRange.substring(slash + 1).trim();
        return total.matches("\\d+") ? total : null;
    }

    private static String reason(int status) {
        if (status == 200) return "OK";
        if (status == 206) return "Partial Content";
        return status < 400 ? "OK" : "Error";
    }

    /** Ferme la connexion quand le WebView a fini de lire la réponse. */
    private static final class DisconnectingStream extends FilterInputStream {
        private final HttpURLConnection conn;

        DisconnectingStream(InputStream in, HttpURLConnection conn) {
            super(in);
            this.conn = conn;
        }

        @Override
        public void close() throws IOException {
            try {
                super.close();
            } finally {
                conn.disconnect();
            }
        }
    }
}
