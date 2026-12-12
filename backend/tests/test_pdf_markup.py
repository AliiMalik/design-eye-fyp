"""User and LLM text must reach the PDF as text, never as ReportLab markup."""

from app.services import pdf

HOSTILE = "a<b> & <img src='http://169.254.169.254/latest'/> <font size=900>.png"
ITEMS = [{"title": HOSTILE, "detail": "keep < 3 CTAs & cut", "severity": "<b",
          "based_on": "<i>"}]
RESULT = {"clarity_score": 50.0, "focus_index": 0.5, "clutter_index": 0.5,
          "focus_nodes": [], "regions": {}}


def test_result_report_survives_hostile_filename_and_suggestions() -> None:
    out = pdf.build_result_report({"original_filename": HOSTILE}, RESULT, None,
                                  {"summary": HOSTILE, "items": ITEMS},
                                  project_title=HOSTILE)
    assert out.startswith(b"%PDF")


def test_flow_report_survives_hostile_text() -> None:
    screens = [{"page_number": 1, "clarity_score": 40.0, "headline": HOSTILE,
                "suggestions": ITEMS, "asset_id": "x"}]
    out = pdf.build_flow_report({"source_filename": HOSTILE, "flow_summary": HOSTILE},
                                screens, {})
    assert out.startswith(b"%PDF")


def test_comparison_report_survives_hostile_filenames() -> None:
    side = {"asset": {"original_filename": HOSTILE}, "result": RESULT}
    out = pdf.build_comparison_report({"clarity_delta": 1.0}, side, side, None, None)
    assert out.startswith(b"%PDF")
