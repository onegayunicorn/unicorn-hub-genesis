# Keep the small JavaScript bridge method callable from WebView.
-keepclassmembers class com.onegayunicorn.vroverlay.VrOverlayService$OverlayBridge {
    @android.webkit.JavascriptInterface <methods>;
}
