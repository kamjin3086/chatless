package com.kamjin.chatless

/**
 * Which persisted flags a revoke must release, decided without Android: the plugin passes in
 * what the system reports for every persisted grant, and this answers with the mode flags for
 * ContentResolver.releasePersistableUriPermission, or null when the app holds nothing for the
 * folder.
 *
 * Exact match only, and that is the point: a grant on a sibling folder is never released
 * here, and a folder the app already lost is not an error. The trap this guards, from
 * issue #229, is a revoke that released only the read flag and left a write-only persisted
 * grant behind through force-stop and reboot.
 */
internal object PersistedGrantRelease {
    /** One persisted grant as the system reports it: which folder, and which flags it covers. */
    data class Held(val uri: String, val read: Boolean, val write: Boolean)

    fun modeFor(held: List<Held>, uri: String, readFlag: Int, writeFlag: Int): Int? {
        val grants = held.filter { it.uri == uri }
        val read = grants.any { it.read }
        val write = grants.any { it.write }
        return when {
            !read && !write -> null
            read && write -> readFlag or writeFlag
            read -> readFlag
            else -> writeFlag
        }
    }
}