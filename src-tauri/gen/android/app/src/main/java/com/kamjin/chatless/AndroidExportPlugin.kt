package com.kamjin.chatless

import android.app.Activity
import android.content.ContentValues
import android.content.Intent
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.pdf.PdfDocument
import android.util.Base64
import androidx.core.content.FileProvider
import app.tauri.annotation.Command
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.ByteArrayOutputStream
import java.io.File
import kotlin.concurrent.thread
import org.json.JSONArray
import org.json.JSONObject

private const val PDF_DOCUMENT_CHAR_LIMIT = 4_000_000

private data class PdfTextStyle(
    val size: Float,
    val color: Int,
    val bold: Boolean,
    val mono: Boolean,
    val topGap: Float,
    val lineFactor: Float,
    val background: Int?,
)

@TauriPlugin
class AndroidExportPlugin(private val activity: Activity) : Plugin(activity) {
    @Command
    fun createPdf(invoke: Invoke) {
        val document = invoke.getArgs().optString("document")
        if (document.isBlank() || document.codePointCount(0, document.length) > PDF_DOCUMENT_CHAR_LIMIT) {
            invoke.reject("PDF export needs a document up to 4 MB.")
            return
        }
        thread(name = "chatless-pdf-export") {
            try {
                val bytes = renderPdf(document)
                val base64 = Base64.encodeToString(bytes, Base64.NO_WRAP)
                activity.runOnUiThread {
                    invoke.resolve(JSObject().apply { put("pdfBase64", base64) })
                }
            } catch (error: Exception) {
                activity.runOnUiThread {
                    invoke.reject("Could not create PDF", error)
                }
            }
        }
    }

    @Command
    fun saveTextFile(invoke: Invoke) {
        val args = invoke.getArgs()
        val name = args.optString("name").trim()
        val mimeType = args.optString("mimeType").ifBlank { "text/plain;charset=utf-8" }
        val text = args.optString("text")
        if (name.isEmpty() || name.length > 180 || !name.endsWith(".txt") || name.contains('/') || name.contains('\\') || name == "." || name == "..") {
            invoke.reject("Invalid text export file name.")
            return
        }
        if (text.length > 4_000_000) {
            invoke.reject("Text export is too large.")
            return
        }
        thread(name = "chatless-text-export") {
            val saved = try {
                saveTextToDownloads(name, mimeType, text)
            } catch (_: Exception) {
                null
            }
            activity.runOnUiThread {
                if (saved == null) {
                    invoke.reject("Could not save export file")
                } else {
                    invoke.resolve(JSObject().apply {
                        put("status", "saved")
                        put("name", saved.first)
                        put("location", saved.second)
                    })
                }
            }
        }
    }

    /** Save to the shared Downloads collection on Android 10+, where no permission is needed. */
    private fun saveTextToDownloads(name: String, mimeType: String, text: String): Pair<String, String>? {
        val resolver = activity.contentResolver
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, name)
                put(MediaStore.Downloads.MIME_TYPE, mimeType)
                put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/")
                put(MediaStore.Downloads.IS_PENDING, 1)
            }
            val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return null
            try {
                resolver.openOutputStream(uri)?.use { it.write(text.toByteArray(Charsets.UTF_8)) } ?: return null
                resolver.update(uri, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }, null, null)
            } catch (error: Exception) {
                runCatching { resolver.delete(uri, null, null) }
                throw error
            }
            val actualName = runCatching {
                resolver.query(uri, arrayOf(MediaStore.Downloads.DISPLAY_NAME), null, null, null)?.use { cursor ->
                    if (cursor.moveToFirst()) cursor.getString(0) else name
                } ?: name
            }.getOrDefault(name)
            return Pair(actualName, "下载/$actualName")
        }
        val dir = File(activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "Chatless")
        if (!dir.exists() && !dir.mkdirs()) return null
        val file = File(dir, name)
        file.writeText(text, Charsets.UTF_8)
        MediaScannerConnection.scanFile(activity, arrayOf(file.absolutePath), null, null)
        return Pair(file.name, file.absolutePath)
    }

    @Command
    fun shareFile(invoke: Invoke) {
        val args = invoke.getArgs()
        val name = args.optString("name").trim()
        val mimeType = args.optString("mimeType")
        val base64 = args.optString("base64")
        if (name.isEmpty() || name.contains('/') || name.contains('\\') || name == "." || name == "..") {
            invoke.reject("Invalid export file name.")
            return
        }
        thread(name = "chatless-export-share") {
            try {
                val bytes = Base64.decode(base64, Base64.DEFAULT)
                val folder = File(activity.cacheDir, "exports").apply { mkdirs() }
                val file = File(folder, name)
                file.writeBytes(bytes)
                val uri: Uri = FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
                val send = Intent(Intent.ACTION_SEND).apply {
                    type = mimeType
                    putExtra(Intent.EXTRA_STREAM, uri)
                    clipData = android.content.ClipData.newUri(activity.contentResolver, name, uri)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                activity.runOnUiThread {
                    try {
                        activity.startActivity(Intent.createChooser(send, name))
                        invoke.resolve(JSObject().apply { put("status", "shared") })
                    } catch (error: Exception) {
                        invoke.reject("Could not share export file", error)
                    }
                }
            } catch (error: Exception) {
                activity.runOnUiThread {
                    invoke.reject("Could not share export file", error)
                }
            }
        }
    }

    private fun renderPdf(documentJson: String): ByteArray {
        val root = JSONObject(documentJson)
        val blocks = root.optJSONArray("blocks") ?: JSONArray()
        val document = PdfDocument()
        val pageWidth = 595
        val pageHeight = 842
        val margin = 42f
        val width = pageWidth - margin * 2
        val footerHeight = 22f
        var pageNumber = 1
        var page = document.startPage(
            PdfDocument.PageInfo.Builder(pageWidth, pageHeight, pageNumber).create()
        )
        var canvas: Canvas = page.canvas
        var cursorY = margin
        val footerPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.rgb(115, 115, 115)
            textSize = 9f
            textAlign = Paint.Align.RIGHT
        }
        fun finishPage() {
            canvas.drawText(pageNumber.toString(), pageWidth - margin, pageHeight - footerHeight, footerPaint)
            document.finishPage(page)
        }
        fun nextPage() {
            finishPage()
            pageNumber += 1
            page = document.startPage(
                PdfDocument.PageInfo.Builder(pageWidth, pageHeight, pageNumber).create()
            )
            canvas = page.canvas
            cursorY = margin
        }

        for (index in 0 until blocks.length()) {
            val block = blocks.optJSONObject(index) ?: continue
            val text = block.optString("text")
            if (text.isEmpty()) continue
            val style = textStyle(block.optString("style", "body"))
            val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                textSize = style.size
                color = style.color
                typeface = when {
                    style.mono -> Typeface.MONOSPACE
                    style.bold -> Typeface.DEFAULT_BOLD
                    else -> Typeface.DEFAULT
                }
            }
            val lineHeight = style.size * style.lineFactor
            val lines = wrapLines(text, paint, width)
            if (cursorY > margin) cursorY += style.topGap
            for (line in lines) {
                if (cursorY + lineHeight > pageHeight - margin - footerHeight) {
                    nextPage()
                }
                if (style.background != null) {
                    val bg = Paint().apply { color = style.background }
                    canvas.drawRect(margin - 4f, cursorY - 1f, pageWidth - margin + 4f, cursorY + lineHeight, bg)
                }
                canvas.drawText(line, margin, cursorY + style.size, paint)
                cursorY += lineHeight
            }
        }

        finishPage()
        val output = ByteArrayOutputStream()
        document.writeTo(output)
        document.close()
        return output.toByteArray()
    }

    private fun textStyle(name: String): PdfTextStyle = when (name) {
        "title" -> PdfTextStyle(21f, Color.rgb(15, 23, 42), true, false, 4f, 1.35f, null)
        "heading" -> PdfTextStyle(14f, Color.rgb(15, 23, 42), true, false, 13f, 1.4f, null)
        "meta" -> PdfTextStyle(9.5f, Color.rgb(100, 116, 139), false, false, 6f, 1.45f, null)
        "quote" -> PdfTextStyle(10f, Color.rgb(100, 116, 139), false, false, 6f, 1.5f, null)
        "code" -> PdfTextStyle(9f, Color.rgb(51, 65, 85), false, true, 4f, 1.45f, Color.rgb(241, 245, 249))
        else -> PdfTextStyle(10.5f, Color.rgb(30, 41, 59), false, false, 5f, 1.55f, null)
    }

    private fun wrapLines(text: String, paint: Paint, width: Float): List<String> {
        val lines = ArrayList<String>()
        for (raw in text.replace("\r", "").split("\n")) {
            if (raw.isEmpty()) {
                lines.add("")
                continue
            }
            var rest = raw
            while (rest.isNotEmpty()) {
                val count = paint.breakText(rest, true, width, null).coerceAtLeast(1)
                val end = count.coerceAtMost(rest.length)
                lines.add(rest.substring(0, end))
                rest = rest.substring(end)
            }
        }
        return lines
    }
}
