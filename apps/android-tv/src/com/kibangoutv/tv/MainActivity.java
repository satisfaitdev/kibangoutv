package com.kibangoutv.tv;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

public class MainActivity extends Activity {
    private WebView webView;
    private WebChromeClient chromeClient;
    private View customView;
    private WebChromeClient.CustomViewCallback customViewCallback;
    private FrameLayout rootLayout;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        rootLayout = new FrameLayout(this);
        rootLayout.setBackgroundColor(Color.parseColor("#0E1318"));

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#0E1318"));
        webView.setFocusable(true);
        webView.setFocusableInTouchMode(true);
        webView.requestFocus();

        WebSettings ws = webView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setDatabaseEnabled(true);
        ws.setMediaPlaybackRequiresUserGesture(false);
        ws.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        ws.setUseWideViewPort(true);
        ws.setLoadWithOverviewMode(true);
        String ua = ws.getUserAgentString();
        if (ua != null) {
            ws.setUserAgentString(ua.replace("; wv", "").replace("Version/4.0 ", "") + " GoogleTV/1.0");
        }

        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true);

        webView.setWebViewClient(new WebViewClient() {
            private boolean isTrustedWebHost(Uri uri) {
                if (uri == null || uri.getHost() == null) return false;
                String h = uri.getHost().toLowerCase(java.util.Locale.ROOT);
                return "kibangoutv.online".equals(h)
                    || h.endsWith(".kibangoutv.online")
                    || "accounts.google.com".equals(h)
                    || "accounts.youtube.com".equals(h)
                    || "saspay.me".equals(h)
                    || h.endsWith(".saspay.me");
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                WebResourceResponse direct = StreamRelay.intercept(request);
                return direct != null ? direct : super.shouldInterceptRequest(view, request);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request != null ? request.getUrl() : null;
                if (uri == null) return false;
                if (isTrustedWebHost(uri)) return false;
                String scheme = uri.getScheme();
                if ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                    return true;
                }
                return false;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request != null && request.isForMainFrame()) {
                    String html = "<!DOCTYPE html><html lang='fr'><head><meta charset='utf-8'><style>"
                        + "body{margin:0;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;background:#0E1318;color:#fff;font-family:sans-serif;text-align:center;padding:32px;}"
                        + "p{color:#94A3B8;max-width:440px;}button{background:#E50914;color:#fff;border:0;padding:14px 28px;border-radius:10px;font-weight:700;font-size:16px;margin-top:14px;}"
                        + "button:focus{outline:3px solid #fff;}</style></head><body><h2>Connexion interrompue</h2><p>Impossible de joindre KibangouTV sur votre TV. Vérifiez votre Wi-Fi ou Ethernet.</p>"
                        + "<button autofocus onclick=\"location.href='https://kibangoutv.online/?tv=1'\">Réessayer</button></body></html>";
                    view.loadDataWithBaseURL("https://kibangoutv.online/", html, "text/html", "UTF-8", null);
                }
            }
        });

        chromeClient = new WebChromeClient() {
            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                if (customView != null) {
                    callback.onCustomViewHidden();
                    return;
                }
                customView = view;
                customViewCallback = callback;
                rootLayout.addView(view, new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                ));
                webView.setVisibility(View.GONE);
            }

            @Override
            public void onHideCustomView() {
                if (customView == null) return;
                rootLayout.removeView(customView);
                customView = null;
                webView.setVisibility(View.VISIBLE);
                if (customViewCallback != null) {
                    customViewCallback.onCustomViewHidden();
                    customViewCallback = null;
                }
            }
        };
        webView.setWebChromeClient(chromeClient);

        rootLayout.addView(webView, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));
        setContentView(rootLayout);
        webView.loadUrl("https://kibangoutv.online/?tv=1");
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK) {
            if (customView != null && chromeClient != null) {
                chromeClient.onHideCustomView();
                return true;
            }
            if (webView != null && webView.canGoBack()) {
                webView.goBack();
                return true;
            }
        }
        if (keyCode == KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE || keyCode == KeyEvent.KEYCODE_MEDIA_PLAY || keyCode == KeyEvent.KEYCODE_MEDIA_PAUSE) {
            webView.evaluateJavascript("(() => { const v = document.querySelector('video.player-video'); if (v) { if (v.paused) v.play(); else v.pause(); } })();", null);
            return true;
        }
        if (keyCode == KeyEvent.KEYCODE_CHANNEL_UP) {
            webView.evaluateJavascript("document.querySelector('.player-zap-next, button[aria-label*=\"Suivant\"]')?.click();", null);
            return true;
        }
        if (keyCode == KeyEvent.KEYCODE_CHANNEL_DOWN) {
            webView.evaluateJavascript("document.querySelector('.player-zap-prev, button[aria-label*=\"Précédent\"]')?.click();", null);
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }
}
