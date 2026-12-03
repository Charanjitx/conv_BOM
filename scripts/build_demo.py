"""Embed the verified sample output into the shared, standalone dashboard."""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.pipeline import extract_demo, read_chunks, validate_rows


def main():
    files = []
    documents = []
    for path in sorted((ROOT / "samples").iterdir()):
        content = path.read_bytes()
        chunks = read_chunks(path.name, content)
        rows, rejected = validate_rows(extract_demo(chunks), chunks)
        files.append({"name": path.name, "text": content.decode("utf-8")})
        documents.append({
            "filename": path.name, "status": "complete",
            "result": {"rows": rows, "rejected": rejected, "chunks": len(chunks)},
        })
    payload = json.dumps({"files": files, "documents": documents}).replace("<", "\\u003c")
    path = ROOT / "app/static/dashboard.html"
    opening = '<script type="application/json" id="fixtures">'
    start, remainder = path.read_text().split(opening, 1)
    _, end = remainder.split("</script>", 1)
    path.write_text(start + opening + payload + "</script>" + end)


if __name__ == "__main__":
    main()
