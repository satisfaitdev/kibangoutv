import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Nettoie les commentaires JS/CSS, supprime toute référence aux source maps publiques,
 * compresse les espaces hors littéraux de chaînes/regex/templates et encode sélectivement
 * les constantes propriétaires tout en vérifiant la validité syntaxique avec `node --check`.
 */
export function stripSourceMapDirectives(code) {
  return String(code || "")
    .replace(/\/\/[#@]\s*sourceMappingURL=[^\r\n]*/gi, "")
    .replace(/\/\*[#@]\s*sourceMappingURL=[\s\S]*?\*\//gi, "");
}

export function minifyJsSafe(rawCode, { verifySyntax = true, isModule = false } = {}) {
  const src = stripSourceMapDirectives(rawCode);
  let out = "";
  const len = src.length;
  let i = 0;
  let lastNonSpace = "";

  const isIdentChar = (c) => /[A-Za-z0-9_$]/.test(c || "");

  while (i < len) {
    const ch = src[i];
    const next = src[i + 1] || "";

    // Single-line comment (careful not to touch regex or URLs inside strings, strings are handled below)
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < len && src[i] !== "\n" && src[i] !== "\r") i++;
      continue;
    }

    // Multi-line comment
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < len && !(src[i] === "*" && src[i + 1] === "/")) i++;
      i += 2;
      if (isIdentChar(lastNonSpace) && isIdentChar(src[i] || "")) {
        out += " ";
      }
      continue;
    }

    // String literals: '...', "..."
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out += ch;
      i++;
      while (i < len) {
        const c = src[i];
        out += c;
        i++;
        if (c === "\\" && i < len) {
          out += src[i];
          i++;
          continue;
        }
        if (c === quote) break;
      }
      lastNonSpace = quote;
      continue;
    }

    // Template literal `...` (preserve verbatim including ${...} expressions safely)
    if (ch === "`") {
      let depth = 0;
      out += ch;
      i++;
      while (i < len) {
        const c = src[i];
        out += c;
        i++;
        if (c === "\\" && i < len) {
          out += src[i];
          i++;
          continue;
        }
        if (c === "$" && src[i] === "{") {
          depth++;
          out += src[i];
          i++;
          continue;
        }
        if (c === "}" && depth > 0) {
          depth--;
          continue;
        }
        if (c === "`" && depth === 0) break;
      }
      lastNonSpace = "`";
      continue;
    }

    // Regex literal /.../flags when preceded by an operator/keyword token
    if (ch === "/" && next !== "/" && next !== "*") {
      const canBeRegex = !lastNonSpace || "([{:;,=!?&|+-*~^%<>".includes(lastNonSpace);
      if (canBeRegex) {
        out += ch;
        i++;
        let inClass = false;
        while (i < len) {
          const c = src[i];
          out += c;
          i++;
          if (c === "\\" && i < len) {
            out += src[i];
            i++;
            continue;
          }
          if (c === "[") inClass = true;
          else if (c === "]") inClass = false;
          else if (c === "/" && !inClass) break;
        }
        while (i < len && /[dgimsuvy]/.test(src[i])) {
          out += src[i];
          i++;
        }
        lastNonSpace = "/";
        continue;
      }
    }

    // Collapse whitespace safely (preserving newlines where ASI may rely on them)
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      let hasNewline = ch === "\n" || ch === "\r";
      i++;
      while (i < len && (src[i] === " " || src[i] === "\t" || src[i] === "\r" || src[i] === "\n")) {
        if (src[i] === "\n" || src[i] === "\r") hasNewline = true;
        i++;
      }
      const nextCh = src[i] || "";
      if (!lastNonSpace || !nextCh) continue;
      if (hasNewline) {
        const safeNoNewlineBefore = ";,)}]:.?".includes(nextCh);
        const safeNoNewlineAfter = "{([,;:=?".includes(lastNonSpace);
        if (!safeNoNewlineBefore && !safeNoNewlineAfter) {
          out += "\n";
          continue;
        }
      }
      if (
        (isIdentChar(lastNonSpace) && isIdentChar(nextCh)) ||
        ((lastNonSpace === "+" || lastNonSpace === "-") && nextCh === lastNonSpace)
      ) {
        out += " ";
      }
      continue;
    }

    out += ch;
    lastNonSpace = ch;
    i++;
  }

  const trimmed = out.trim();
  if (verifySyntax && trimmed.length > 0) {
    const tmpFile = path.join(os.tmpdir(), `kib_min_chk_${process.pid}_${Date.now()}.${isModule ? "mjs" : "js"}`);
    try {
      fs.writeFileSync(tmpFile, trimmed, "utf8");
      execFileSync(process.execPath, ["--check", tmpFile], { stdio: "pipe" });
    } catch {
      return src;
    } finally {
      try { fs.unlinkSync(tmpFile); } catch {}
    }
  }
  return trimmed;
}

/**
 * Obfuscation sélective légère : masque les littéraux sensibles d'API internes dans une table d'index
 * encodée en base64 sans casser le profil de performance 2G/3G ni les lecteurs Hls.js / <video>.
 */
export function obfuscateProprietaryJs(rawCode) {
  const minified = minifyJsSafe(rawCode, { verifySyntax: true });
  const pool = [];
  const poolIndex = new Map();

  const registerStr = (val) => {
    if (poolIndex.has(val)) return poolIndex.get(val);
    const idx = pool.length;
    pool.push(Buffer.from(val, "utf8").toString("base64"));
    poolIndex.set(val, idx);
    return idx;
  };

  const transformed = minified.replace(
    /(["'])(\/api\/[a-z0-9/_?=&-]+|kibangou_[a-z0-9_]+|__kib[A-Za-z0-9_]+)\1/g,
    (full, _q, inner, offset, whole) => {
      // Never replace object property keys followed by ':'
      const after = whole.slice(offset + full.length).trimStart();
      if (after.startsWith(":")) return full;
      const idx = registerStr(inner);
      return `__k0x(${idx})`;
    }
  );

  if (pool.length === 0) return minified;
  const header = `const __k0t=${JSON.stringify(pool)},__k0c={},__k0x=(i)=>__k0c[i]||(__k0c[i]=atob(__k0t[i]));`;
  const candidate = `${header}\n${transformed}`;

  const tmpFile = path.join(os.tmpdir(), `kib_obf_chk_${process.pid}_${Date.now()}.js`);
  try {
    fs.writeFileSync(tmpFile, candidate, "utf8");
    execFileSync(process.execPath, ["--check", tmpFile], { stdio: "pipe" });
    return candidate;
  } catch {
    return minified;
  } finally {
    try { fs.unlinkSync(tmpFile); } catch {}
  }
}

export function minifyCssSafe(rawCss) {
  return stripSourceMapDirectives(rawCss)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\s+/g, " ")
    .replace(/\s*([{}:;,])\s*/g, "$1")
    .replace(/;}/g, "}")
    .trim();
}

/**
 * Garde d'exécution Production (silencie les journaux internes en prod sans jamais bloquer F12,
 * clic droit, raccourcis clavier, lecteurs d'écran ou technologies d'assistance).
 */
export const PROD_CONSOLE_GUARD_SNIPPET = `<script>(function(){var h=location.hostname;var isDev=h==="localhost"||h==="127.0.0.1"||h.endsWith(".local");window.__KIB_ENV__=isDev?"development":"production";if(!isDev&&window.console){var noop=function(){};console.debug=noop;console.log=noop;console.info=noop;console.trace=noop;}})();</script>`;

export function minifyHtmlProduction(rawHtml, { injectProdGuard = true } = {}) {
  let html = stripSourceMapDirectives(rawHtml);
  // Remove HTML comments (except conditional/carousel markers if any)
  html = html.replace(/<!--(?!\s*\[if)[\s\S]*?-->/g, "");

  // Minify inline <style> blocks
  html = html.replace(/<style([^>]*)>([\s\S]*?)<\/style>/gi, (_m, attrs, css) => {
    return `<style${attrs}>${minifyCssSafe(css)}</style>`;
  });

  // Minify inline <script> blocks safely
  html = html.replace(/<script([^>]*)>([\s\S]*?)<\/script>/gi, (full, attrs, js) => {
    if (/\bsrc\s*=/i.test(attrs)) return full;
    if (/type\s*=\s*["'](importmap|application\/json|application\/ld\+json)["']/i.test(attrs)) return full;
    const isMod = /type\s*=\s*["']module["']/i.test(attrs);
    return `<script${attrs}>${minifyJsSafe(js, { verifySyntax: true, isModule: isMod })}</script>`;
  });

  if (injectProdGuard && !html.includes("__KIB_ENV__")) {
    html = html.replace(/<head([^>]*)>/i, `<head$1>${PROD_CONSOLE_GUARD_SNIPPET}`);
  }
  return html;
}
