package com.kamjin.chatless

import com.kamjin.chatless.PersistedGrantRelease.Held
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * Which persisted flags a revoke must release, for the exact folder asked about and nothing
 * else. The trap these guard, from issue #229: revoking a folder released only its read flag,
 * so a write-only persisted grant survived force-stop and reboot (dumpsys showed
 * `persisted=0x2` on a folder the app had revoked).
 */
class PersistedGrantReleaseTest {
    private val readFlag = 0x1
    private val writeFlag = 0x2

    private fun held(vararg entries: Pair<String, Pair<Boolean, Boolean>>) =
        entries.map { Held(it.first, it.second.first, it.second.second) }

    @Test fun releasesReadAndWriteWhenTheSystemHoldsBothForTheExactUri() {
        val mode = PersistedGrantRelease.modeFor(
            held("tree/a" to (true to false), "tree/a" to (false to true)),
            "tree/a",
            readFlag,
            writeFlag,
        )
        assertEquals(readFlag or writeFlag, mode)
    }

    @Test fun releasesWriteAloneWhenOnlyTheWriteFlagSurvived() {
        val mode = PersistedGrantRelease.modeFor(
            held("tree/a" to (false to true)),
            "tree/a",
            readFlag,
            writeFlag,
        )
        assertEquals(writeFlag, mode)
    }

    @Test fun releasesReadAloneWhenOnlyReadIsHeld() {
        val mode = PersistedGrantRelease.modeFor(
            held("tree/a" to (true to false)),
            "tree/a",
            readFlag,
            writeFlag,
        )
        assertEquals(readFlag, mode)
    }

    @Test fun aFolderTheAppHoldsNothingForIsAlreadyGoneAndIsNotAnError() {
        assertNull(PersistedGrantRelease.modeFor(emptyList(), "tree/a", readFlag, writeFlag))
        assertNull(
            PersistedGrantRelease.modeFor(
                held("tree/b" to (true to true)),
                "tree/a",
                readFlag,
                writeFlag,
            ),
        )
    }

    @Test fun aSiblingFoldersGrantIsNeverReleased() {
        val mode = PersistedGrantRelease.modeFor(
            held("tree/b" to (true to true), "tree/a" to (true to false)),
            "tree/a",
            readFlag,
            writeFlag,
        )
        assertEquals(readFlag, mode)
    }
}