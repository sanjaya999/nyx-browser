# Nyx Browser ProGuard / R8 rules

# Keep kotlinx.serialization generated serializers and serializable models
-keepattributes *Annotation*, InnerClasses
-dontnote kotlinx.serialization.AnnotationsKt

-keepclassmembers class kotlinx.serialization.json.** {
    *** Companion;
}
-keepclasseswithmembers class kotlinx.serialization.json.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keep,includedescriptorclasses class com.nyx.browser.**$$serializer { *; }
-keepclassmembers class com.nyx.browser.** {
    *** Companion;
}
-keepclasseswithmembers class com.nyx.browser.** {
    kotlinx.serialization.KSerializer serializer(...);
}

# Keep WebView JavaScript bridge methods
-keepclassmembers class com.nyx.browser.** {
    @android.webkit.JavascriptInterface <methods>;
}
