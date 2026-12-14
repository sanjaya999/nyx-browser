package com.nyx.browser.adblock

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

@Serializable
data class AndroidRulesetV1(
    val version: Int = 1,
    val generatedAt: String = "",
    val blockedDomains: List<String> = emptyList(),
    val exceptionDomains: List<String> = emptyList(),
    val urlRules: List<UrlRule> = emptyList(),
    val cosmeticGlobal: List<String> = emptyList(),
    val cosmeticByDomain: Map<String, CosmeticDomainRules> = emptyMap(),
    val urlCleaner: UrlCleanerRules = UrlCleanerRules(),
    val httpsFirst: HttpsFirstRules = HttpsFirstRules()
)

@Serializable
data class UrlRule(
    val pattern: String,
    val token: String = "",
    val isException: Boolean = false,
    val thirdParty: Boolean? = null,
    val domains: List<String> = emptyList(),
    val notDomains: List<String> = emptyList(),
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
}
