package com.nyx.browser.adblock

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNames
import kotlinx.serialization.json.decodeFromStream

@Serializable
data class AndroidRulesetV1(
    val version: Int = 1,
    val generatedAt: String = "",
    val blockedDomains: List<String> = emptyList(),
    val exceptionDomains: List<String> = emptyList(),
    val urlRules: List<UrlRule> = emptyList(),
    val cosmeticGlobal: List<String> = emptyList(),
    val cosmeticByDomain: Map<String, CosmeticDomainRules> = emptyMap(),
    /** `trackingParams` section of ruleset.v1.json (see adblock-core TrackingParamsConfig). */
    val trackingParams: TrackingParamsRules? = null,
    /** Legacy / test-only direct cleaner config; [effectiveUrlCleaner] prefers [trackingParams]. */
    val urlCleaner: UrlCleanerRules = UrlCleanerRules(),
    val httpsFirst: HttpsFirstRules = HttpsFirstRules()
) {
    val effectiveUrlCleaner: UrlCleanerRules
        get() = trackingParams?.let {
            UrlCleanerRules(
                globalPrefixes = it.globalPrefixes,
                global = it.globalParams,
                scoped = it.scopedParams,
                exceptHosts = it.exceptHosts
            )
        } ?: urlCleaner
}

@Serializable
data class TrackingParamsRules(
    val globalPrefixes: List<String> = emptyList(),
    val globalParams: List<String> = emptyList(),
    val scopedParams: Map<String, List<String>> = emptyMap(),
    val exceptHosts: List<String> = emptyList()
)

@OptIn(ExperimentalSerializationApi::class)
@Serializable
data class UrlRule(
    val pattern: String,
    val token: String = "",
    val isException: Boolean = false,
    val thirdParty: Boolean? = null,
    val domains: List<String> = emptyList(),
    @JsonNames("notDomains")
    val excludedDomains: List<String> = emptyList(),
    val resourceTypes: List<String> = emptyList(),
    val strictOnly: Boolean = false
)

@Serializable
data class CosmeticDomainRules(
    val hide: List<String> = emptyList(),
    val unhide: List<String> = emptyList()
)

@Serializable
data class UrlCleanerRules(
    val globalPrefixes: List<String> = emptyList(),
    val global: List<String> = emptyList(),
    val scoped: Map<String, List<String>> = emptyMap(),
    val exceptHosts: List<String> = emptyList()
)

@Serializable
data class HttpsFirstRules(
    val neverUpgrade: List<String> = emptyList()
)

object RulesetJson {
    val instance: Json = Json {
        ignoreUnknownKeys = true
        coerceInputValues = true
        isLenient = true
    }

    fun decode(json: String): AndroidRulesetV1 =
        instance.decodeFromString(AndroidRulesetV1.serializer(), json)

    @OptIn(ExperimentalSerializationApi::class)
    fun decodeStream(input: java.io.InputStream): AndroidRulesetV1 =
        instance.decodeFromStream(AndroidRulesetV1.serializer(), input)
}
