package com.kamjin.chatless

import java.io.InputStream
import java.io.OutputStream

/**
 * The stream half of a text-file write, kept free of Android types so the rules below can be
 * tested on a plain JVM against a fake provider.
 *
 * A provider's mode string is a request, not a contract: the emulator's ExternalStorageProvider
 * opens "w" without truncating, so replacing "ALPHA" with "BETA" used to leave "BETAA" behind.
 * Overwrites therefore always ask for a truncating stream, an append never treats a file it
 * cannot read as empty, and once a stream is open a failed write or close is a failure -
 * retrying could duplicate bytes the provider already took.
 */
internal object DocumentWrite {

    /** Replaces the whole file; Request truncation explicitly from the provider. */
    fun overwrite(openOutput: (String) -> OutputStream?, bytes: ByteArray) {
        val stream = openOutput("wt") ?: throw IllegalStateException("no stream")
        stream.use { it.write(bytes) }
    }

    /**
     * Appends to an existing file. [openAppending] is the provider's favour ("wa"): when it is
     * null, or cannot be opened, the file is read back and rewritten in full. Once the append
     * stream is open, its write and close are the whole story - a failure there propagates
     * instead of falling through to a rewrite that would duplicate whatever already landed.
     */
    fun append(
        openAppending: (() -> OutputStream?)?,
        openExisting: () -> InputStream?,
        openRewriting: () -> OutputStream?,
        bytes: ByteArray,
    ) {
        if (openAppending != null) {
            val stream = try {
                openAppending()
            } catch (_: Exception) {
                null
            }
            if (stream != null) {
                stream.use { it.write(bytes) }
                return
            }
        }
        val existing = openExisting()?.use { it.readBytes() }
            ?: throw IllegalStateException("cannot read existing")
        val stream = openRewriting() ?: throw IllegalStateException("no stream")
        stream.use {
            it.write(existing)
            it.write(bytes)
        }
    }
}