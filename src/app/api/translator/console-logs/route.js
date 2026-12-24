import { NextResponse } from "next/server";
import { clearConsoleLogs, getConsoleLogs, initConsoleLogCapture } from "@/lib/consoleLogBuffer";

initConsoleLogCapture();

export async function GET(request) {
  try {
    const logs = getConsoleLogs();
    const { searchParams } = new URL(request.url);

    if (searchParams.get("download") === "1") {
      const format = searchParams.get("format") === "jsonl" ? "jsonl" : "log";
      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const filename = `9router-console-${stamp}.${format}`;
      const body =
        format === "jsonl"
          ? logs.map((e) => JSON.stringify(e)).join("\n")
          : logs.map((e) => e.line).join("\n");

      return new Response(body, {
        headers: {
          "Content-Type": format === "jsonl" ? "application/x-ndjson; charset=utf-8" : "text/plain; charset=utf-8",
          "Content-Disposition": `attachment; filename="${filename}"`,
          "Cache-Control": "no-store",
        },
      });
    }

    return NextResponse.json({ success: true, logs });
  } catch (error) {
    console.error("Error getting console logs:", error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

export async function DELETE() {
  try {
    clearConsoleLogs();
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Error clearing console logs:", error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
