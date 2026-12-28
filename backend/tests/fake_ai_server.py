"""A stand-in for Anthropic's API, for the browser journeys (`frontend/e2e`).

Run it with `python -m tests.fake_ai_server <port>` and start the app with
`ANTHROPIC_BASE_URL` pointing at it. The app's own AI code and the real SDK run
unchanged; only the answers are canned (`QA-8`: no provider is ever called).

The answers are built from the app's own result types, so a changed schema
breaks this loudly instead of leaving the journeys testing an old shape.
"""

import json
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from app.services.extraction import ExtractedQuestion, ExtractionResult
from app.services.marking import MarkingResult, QuestionMarkDraft
from tests.ai_stream_fakes import sse_message


def _questions() -> ExtractionResult:
    return ExtractionResult(
        questions=[
            ExtractedQuestion(
                number="1",
                text_summary="Explain what an isotope is",
                max_marks=4,
                topic_codes=[],
                has_mark_scheme=True,
            ),
            ExtractedQuestion(
                number="2",
                text_summary="Calculate the relative atomic mass",
                max_marks=3,
                topic_codes=[],
                has_mark_scheme=True,
            ),
        ]
    )


def _marks(request: dict) -> MarkingResult:
    """Sure of both marks, and backed by a mark scheme: exactly the case that would
    reach a student unchecked if marks ever went out on their own. The
    transcription says how many different pictures arrived, so a lost or repeated
    page shows on the tutor's screen."""
    pictures = {
        block["source"]["data"]
        for message in request["messages"]
        for block in message["content"]
        if block["type"] == "image"
    }
    read = f"Read from {len(pictures)} different pictures"
    return MarkingResult(
        questions=[
            QuestionMarkDraft(
                item=1,
                number="1",
                transcription=read,
                proposed_marks=3,
                feedback="Say that the number of protons is the same.",
                confidence="high",
            ),
            QuestionMarkDraft(
                item=2,
                number="2",
                transcription=read,
                proposed_marks=1,
                feedback="Right method, wrong total.",
                confidence="high",
            ),
        ]
    )


def answer(request: dict) -> str | None:
    """The canned answer for one request, or None for a call no journey needs yet."""
    schema = json.dumps(request.get("output_config", {}))
    if '"proposed_marks"' in schema:
        return _marks(request).model_dump_json()
    if '"text_summary"' in schema:
        return _questions().model_dump_json()
    return None


class _Handler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        """So the test runner can tell the server is up."""
        self._send(200, "text/plain", b"ok")

    def do_POST(self) -> None:
        text = answer(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        if text is None:
            error = {"type": "invalid_request_error", "message": "no canned answer for this"}
            body = json.dumps({"type": "error", "error": error}).encode()
            self._send(400, "application/json", body)
        else:
            self._send(200, "text/event-stream", sse_message(text))

    def _send(self, status: int, content_type: str, body: bytes) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), _Handler).serve_forever()
