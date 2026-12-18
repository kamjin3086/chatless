package com.kamjin.chatless

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream

/**
 * The stream rules of a text-file write, against a fake SAF provider that behaves like the
 * emulator's ExternalStorageProvider: "w" writes without truncating, only "wt" truncates,
 * "wa" appends. The traps these guard: replacing "ALPHA" with "BETA" under a provider that
 * does not truncate left "BETAA" behind, and an append over a file it could not read used
 * to treat that file as empty and destroy it.
 */
class DocumentWriteTest {

    private fun bytes(text: String) = text.toByteArray(Charsets.UTF_8)

    @Test fun overwriteReplacesShorterContentAndLeavesNoTail() {
        val provider = FakeProvider("ALPHA")
        DocumentWrite.overwrite(provider::open, bytes("BETA"))
        assertEquals("BETA", String(provider.contents))
    }

    @Test fun overwriteThenAppendMatchesTheEmulatorReproduction() {
        val provider = FakeProvider("ALPHA")
        DocumentWrite.overwrite(provider::open, bytes("BETA"))
        DocumentWrite.append(
            openAppending = { provider.open("wa") },
            openExisting = { provider.read() },
            openRewriting = { provider.open("w") },
            bytes = bytes("-Z"),
        )
        assertEquals("BETA-Z", String(provider.contents))
    }

    @Test fun overwriteHandlesLongerContentAndNonAsciiBytes() {
        val longer = FakeProvider("XY")
        DocumentWrite.overwrite(longer::open, bytes("a longer replacement"))
        assertEquals("a longer replacement", String(longer.contents))

        val multibyte = FakeProvider("名前名前")
        DocumentWrite.overwrite(multibyte::open, bytes("名"))
        assertEquals("名", String(multibyte.contents))
    }

    @Test fun appendAddsToTheEndWhenTheProviderAppends() {
        val provider = FakeProvider("abc")
        DocumentWrite.append(
            openAppending = { provider.open("wa") },
            openExisting = { provider.read() },
            openRewriting = { provider.open("w") },
            bytes = bytes("def"),
        )
        assertEquals("abcdef", String(provider.contents))
        assertEquals(listOf("wa"), provider.openedModes)
    }

    @Test fun appendFallsBackToReadAndRewriteWhenAppendIsUnavailable() {
        val skipped = FakeProvider("abc")
        DocumentWrite.append(
            openAppending = null,
            openExisting = { skipped.read() },
            openRewriting = { skipped.open("w") },
            bytes = bytes("def"),
        )
        assertEquals("abcdef", String(skipped.contents))

        val refused = FakeProvider("abc")
        DocumentWrite.append(
            openAppending = { throw FileNotFoundException("no append here") },
            openExisting = { refused.read() },
            openRewriting = { refused.open("w") },
            bytes = bytes("def"),
        )
        assertEquals("abcdef", String(refused.contents))
    }

    @Test fun appendRefusesWhenTheExistingFileCannotBeRead() {
        // An unreadable file is never "empty": writing only the new bytes over it would
        // destroy what the function could not see.
        val provider = FakeProvider("SECRET")
        assertThrows(IllegalStateException::class.java) {
            DocumentWrite.append(
                openAppending = null,
                openExisting = { null },
                openRewriting = { provider.open("w") },
                bytes = bytes("NEW"),
            )
        }
        assertEquals("SECRET", String(provider.contents))
        assertTrue(provider.openedModes.isEmpty())
    }

    @Test fun appendRefusesWhenNoRewriteStreamIsAvailable() {
        val provider = FakeProvider("abc")
        assertThrows(IllegalStateException::class.java) {
            DocumentWrite.append(
                openAppending = null,
                openExisting = { provider.read() },
                openRewriting = { null },
                bytes = bytes("def"),
            )
        }
        assertEquals("abc", String(provider.contents))
    }

    @Test fun overwriteRefusesWhenNoStreamIsAvailable() {
        val provider = FakeProvider("keep")
        assertThrows(IllegalStateException::class.java) {
            DocumentWrite.overwrite({ null }, bytes("new"))
        }
        assertEquals("keep", String(provider.contents))
    }

    @Test fun appendDoesNotRewriteAfterAPartialWrite() {
        // The append stream took part of the bytes and then failed: a rewrite would
        // duplicate whatever already landed.
        val provider = FakeProvider("OLD")
        provider.failWriteAt = 2
        assertThrows(IOException::class.java) {
            DocumentWrite.append(
                openAppending = { provider.open("wa") },
                openExisting = { provider.read() },
                openRewriting = { provider.open("w") },
                bytes = bytes("XYZ"),
            )
        }
        assertEquals("OLDX", String(provider.contents))
        assertEquals(listOf("wa"), provider.openedModes)
    }

    @Test fun appendDoesNotRewriteAfterACloseFailure() {
        val provider = FakeProvider("OLD")
        provider.failClose = true
        assertThrows(IOException::class.java) {
            DocumentWrite.append(
                openAppending = { provider.open("wa") },
                openExisting = { provider.read() },
                openRewriting = { provider.open("w") },
                bytes = bytes("XYZ"),
            )
        }
        // The bytes landed exactly once; a rewrite after the close failure would duplicate them.
        assertEquals("OLDXYZ", String(provider.contents))
        assertEquals(listOf("wa"), provider.openedModes)
    }

    @Test fun overwritePropagatesAWriteFailure() {
        val provider = FakeProvider("keep")
        provider.failWriteAt = 1
        assertThrows(IOException::class.java) {
            DocumentWrite.overwrite(provider::open, bytes("new"))
        }
    }

    /**
     * A stand-in for a SAF provider that reproduces the emulator trap: "w" writes from the
     * start without truncating, only "wt" truncates, "wa" appends. Streams can be told to
     * fail on a given byte or on close.
     */
    private class FakeProvider(initial: String = "") {
        var contents: ByteArray = initial.toByteArray(Charsets.UTF_8)
        val openedModes = mutableListOf<String?>()
        var failWriteAt: Int? = null
        var failClose = false
        private var writeCount = 0

        fun open(mode: String?): OutputStream {
            openedModes += mode
            return when (mode) {
                "wt" -> Truncating()
                "w" -> Replacing()
                "wa" -> Appending()
                else -> throw FileNotFoundException("unsupported mode: $mode")
            }
        }

        fun read(): InputStream = ByteArrayInputStream(contents)

        private fun land() {
            writeCount++
            if (failWriteAt == writeCount) throw IOException("write failed at byte $writeCount")
        }

        private inner class Truncating : OutputStream() {
            private val written = ByteArrayOutputStream()

            init {
                contents = ByteArray(0)
            }

            override fun write(b: Int) {
                land()
                written.write(b)
            }

            override fun close() {
                if (failClose) throw IOException("close failed")
                contents = written.toByteArray()
            }
        }

        private inner class Replacing : OutputStream() {
            private var position = 0

            override fun write(b: Int) {
                land()
                contents = if (position < contents.size) {
                    contents.also { it[position] = b.toByte() }
                } else {
                    contents + b.toByte()
                }
                position++
            }
        }

        private inner class Appending : OutputStream() {
            override fun write(b: Int) {
                land()
                contents += b.toByte()
            }

            override fun close() {
                if (failClose) throw IOException("close failed")
            }
        }
    }
}