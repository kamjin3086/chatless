package com.kamjin.chatless

import org.junit.Assert.*
import org.junit.Test

class AndroidDirectoryInventoryTest {
    private val root = DirectoryRow("provider:private/root", "Inbox", true)
    private val nested = DirectoryRow("provider:private/deep", "Nested", true)
    private val file = DirectoryRow("provider:private/file", "notes.txt", false, "text/plain", 80, null)
    private val locked = DirectoryRow("provider:private/locked", "Locked", true)
    private val outside = DirectoryRow("provider:outside", "Do not read", true)

    @Test fun inventoriesOnlyDescendantsAndReportsUnreadableBranchesAndRows() {
        val accessed = mutableListOf<String>()
        val children = mapOf(root.documentId to listOf(nested, locked, null), nested.documentId to listOf(file, root))
        val inventory = AndroidDirectoryInventory("grant-one", nowMs = { 0L }).scan(root, readChildren = { id, accept ->
            accessed.add(id)
            children[id]?.all(accept) ?: false
        })
        assertEquals(listOf(root.documentId, nested.documentId, locked.documentId), accessed)
        assertFalse(outside.documentId in accessed)
        assertEquals(listOf("Nested", "Locked", "notes.txt"), inventory.entries.map { it.item.name })
        assertEquals(inventory.folder.handle, inventory.entries.first().parentHandle)
        assertEquals(inventory.entries.first().item.handle, inventory.entries.last().parentHandle)
        assertEquals(listOf("unreadable", "duplicate_or_cycle", "unreadable"), inventory.omissions.map { it.reason })
        assertEquals(inventory.entries[1].item.handle, inventory.omissions.last().parentHandle)
        assertFalse(inventory.toString().contains("provider:"))
    }

    @Test fun handlesAreStableWithinASelectionAndUnrelatedAfterReselect() {
        fun scan(selection: String) = AndroidDirectoryInventory(selection, nowMs = { 0L }).scan(root, readChildren = { _, accept -> accept(file) })
        assertEquals(scan("grant-one"), scan("grant-one"))
        assertNotEquals(scan("grant-one").folder.handle, scan("grant-two").folder.handle)
        assertNotEquals(scan("grant-one").entries.single().item.handle, scan("grant-two").entries.single().item.handle)
    }

    @Test fun boundsProviderRowsAndDepthAndReportsLimits() {
        var delivered = 0
        val bounded = AndroidDirectoryInventory("grant", maxEntries = 2, nowMs = { 0L }).scan(root, readChildren = { _, accept ->
            (1..500).all { n ->
                delivered += 1
                accept(file.copy(documentId = "$n"))
            }
        })
        assertEquals(2, delivered)
        assertEquals(2, bounded.entries.size)
        assertEquals("limit", bounded.totals.stopped)
        assertEquals(2, bounded.totals.scanned)

        val shallow = AndroidDirectoryInventory("grant", maxDepth = 1, nowMs = { 0L }).scan(root, readChildren = { id, accept ->
            assertEquals(root.documentId, id)
            accept(nested)
        })
        assertEquals("depth_limit", shallow.omissions.single().reason)
        assertEquals("Nested", shallow.omissions.single().item?.name)
    }

    /** Children by document id; a branch missing from the map reads as unreadable, as on a device. */
    private fun readerOf(children: Map<String, List<DirectoryRow>>): (String, (DirectoryRow?) -> Boolean) -> Boolean =
        { id, accept -> children[id]?.all(accept) ?: false }

    @Test fun keptFileTotalsSeparateTheFilterKeptSetFromTheWholeWalk() {
        val docs = DirectoryRow("docs", "Docs", true)
        val note = DirectoryRow("note", "note.txt", false, "text/plain", 1024, 5)
        val big = DirectoryRow("big", "big.bin", false, "application/octet-stream", 2097152, 9)
        val photo = DirectoryRow("photo", "photo.jpg", false, "image/jpeg", 4194304, 3)
        val ghost = DirectoryRow("ghost", "ghost", false, null, null, null)
        val read = readerOf(mapOf(root.documentId to listOf(docs, photo, ghost), docs.documentId to listOf(note, big)))
        val inventory = AndroidDirectoryInventory("grant", nowMs = { 0L })

        val walk = inventory.summarize(root, read, DirectoryFilters.none)
        assertEquals(5, walk.totals.scanned)
        assertEquals(4, walk.totals.files)
        assertEquals(1, walk.totals.directories)
        assertEquals(6292480L, walk.totals.bytes)
        // With no filter every row is kept, so the kept-file view equals the walk.
        assertEquals(5, walk.totals.matched)
        assertEquals(4, walk.totals.matchedFiles)
        assertEquals(6292480L, walk.totals.matchedBytes)
        assertEquals(1, walk.totals.matchedFilesWithoutSize)
        assertEquals(0, walk.totals.unknownMetadata)
        assertEquals(walk.totals.matchedFiles, walk.groups.sumOf { it.count })
        assertEquals(walk.totals.matchedBytes, walk.groups.sumOf { it.bytes })

        val kept = inventory.summarize(root, read, DirectoryFilters.of(null, "image/", null, null, null, null))
        // The walk numbers do not move: files/bytes still describe every row the walk saw.
        assertEquals(5, kept.totals.scanned)
        assertEquals(4, kept.totals.files)
        assertEquals(6292480L, kept.totals.bytes)
        // matched counts the kept rows with the folder; the file-only view sits next to it.
        assertEquals(3, kept.totals.matched)
        assertEquals(2, kept.totals.matchedFiles)
        assertEquals(4194304L, kept.totals.matchedBytes)
        assertEquals(1, kept.totals.matchedFilesWithoutSize)
        assertEquals(1, kept.totals.unknownMetadata)
        // The groups sum to the kept-file view, not the walk.
        assertEquals(listOf("image/jpeg", "Unknown type"), kept.groups.map { it.label })
        assertEquals(kept.totals.matchedFiles, kept.groups.sumOf { it.count })
        assertEquals(kept.totals.matchedBytes, kept.groups.sumOf { it.bytes })
        // The top lists hold kept files only: the excluded note.txt and big.bin are not in them.
        assertEquals(listOf("photo.jpg"), kept.largest.map { it.item.name })
        assertEquals(listOf("photo.jpg"), kept.newest.map { it.item.name })
        assertEquals(listOf("photo.jpg"), kept.oldest.map { it.item.name })
    }

    @Test fun aKeptFileWhoseSizeIsUnknownIsCountedWithoutBytes() {
        val small = DirectoryRow("small", "small.txt", false, "text/plain", 512, 1)
        val large = DirectoryRow("large", "large.bin", false, "application/octet-stream", 2097152, 2)
        val ghost = DirectoryRow("ghost", "ghost", false, null, null, 3)
        val read = readerOf(mapOf(root.documentId to listOf(small, large, ghost)))
        val kept = AndroidDirectoryInventory("grant", nowMs = { 0L })
            .summarize(root, read, DirectoryFilters.of(null, null, 1048576, null, null, null))
        assertEquals(3, kept.totals.files)
        assertEquals(2097664L, kept.totals.bytes)
        // small.txt is out; ghost could not be checked against the size filter, so it stays kept.
        assertEquals(2, kept.totals.matched)
        assertEquals(2, kept.totals.matchedFiles)
        // The unknown size adds no bytes and is counted instead, never read as zero.
        assertEquals(2097152L, kept.totals.matchedBytes)
        assertEquals(1, kept.totals.matchedFilesWithoutSize)
        assertEquals(1, kept.totals.unknownMetadata)
        assertEquals(kept.totals.matchedFiles, kept.groups.sumOf { it.count })
        assertEquals(kept.totals.matchedBytes, kept.groups.sumOf { it.bytes })
    }

    @Test fun topListsComeBackSortedAndHoldOnlyKeptFiles() {
        fun file(id: String, name: String, size: Long, modified: Long) =
            DirectoryRow(id, name, false, "application/octet-stream", size, modified)
        val a = file("a", "a.bin", 2097152, 100)
        val b = file("b", "b.bin", 524288, 200)
        val c = file("c", "c.bin", 4194304, 300)
        val d = file("d", "d.bin", 1048576, 400)
        val e = file("e", "e.bin", 1024, 500)
        val read = readerOf(mapOf(root.documentId to listOf(a, b, c, d, e)))
        val inventory = AndroidDirectoryInventory("grant", nowMs = { 0L })

        // d.bin sits exactly on the floor and is kept; b.bin and e.bin are out.
        val kept = inventory.summarize(root, read, DirectoryFilters.of(null, null, 1048576, null, null, null))
        assertEquals(listOf("c.bin", "a.bin", "d.bin"), kept.largest.map { it.item.name })
        assertEquals(listOf("d.bin", "c.bin", "a.bin"), kept.newest.map { it.item.name })
        assertEquals(listOf("a.bin", "c.bin", "d.bin"), kept.oldest.map { it.item.name })

        // Without a filter every file is kept, and the lists still come back in their own order.
        val all = inventory.summarize(root, read)
        assertEquals(listOf("c.bin", "a.bin", "d.bin", "b.bin", "e.bin"), all.largest.map { it.item.name })
        assertEquals(listOf("e.bin", "d.bin", "c.bin", "b.bin", "a.bin"), all.newest.map { it.item.name })
        assertEquals(listOf("a.bin", "b.bin", "c.bin", "d.bin", "e.bin"), all.oldest.map { it.item.name })
    }

    @Test fun aPageSkipsMatchedRowsFoldersIncluded() {
        val docs = DirectoryRow("docs", "Docs", true)
        val photo = DirectoryRow("photo", "photo.jpg", false, "image/jpeg", 800, 1)
        val note = DirectoryRow("note", "notes.txt", false, "text/plain", 100, 2)
        val read = readerOf(mapOf(root.documentId to listOf(docs, photo, note), docs.documentId to emptyList()))
        val inventory = AndroidDirectoryInventory("grant", nowMs = { 0L })

        // The folder itself is matched row 1, so offset 1 starts the page after it.
        assertEquals(listOf("Docs", "photo.jpg", "notes.txt"), inventory.scan(root, read, limit = 10).entries.map { it.item.name })
        val offset = inventory.scan(root, read, limit = 10, offset = 1)
        assertEquals(listOf("photo.jpg", "notes.txt"), offset.entries.map { it.item.name })
        assertEquals(3, offset.totals.matched)

        // A filter decides what a row is, but an excluded row never consumes an offset slot.
        val filtered = inventory.scan(root, read, DirectoryFilters.of(null, "image/", null, null, null, null), limit = 10, offset = 1)
        assertEquals(listOf("photo.jpg"), filtered.entries.map { it.item.name })
        assertEquals(2, filtered.totals.matched)
    }
}
