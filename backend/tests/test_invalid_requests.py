"""A refused request is a 422, whatever it was refused for (T-034).

FastAPI's own handler repeats the refused value back, and two kinds of value
cannot be written as JSON, so the refusal came back as a 500."""

import json

import pytest

LOGIN = "/api/v1/auth/login"


async def _post_raw(client, body: str):
    return await client.post(LOGIN, content=body, headers={"Content-Type": "application/json"})


async def test_the_shape_is_fastapis_without_the_value(client):
    resp = await client.post(LOGIN, json={"identifier": "someone", "password": ["my-secret"]})
    assert resp.status_code == 422
    (error,) = resp.json()["detail"]
    assert set(error) == {"type", "loc", "msg"}
    assert error["loc"] == ["body", "password"]
    assert "my-secret" not in resp.text


async def test_a_value_that_cannot_be_written_back_is_still_a_422(client):
    resp = await _post_raw(client, '{"identifier": "someone", "password": {"x": "\\ud800"}}')
    assert resp.status_code == 422, resp.text
    assert json.loads(resp.text)["detail"][0]["loc"] == ["body", "password"]


async def test_a_value_nested_hundreds_deep_is_a_422_naming_the_field(client):
    value = "[" * 600 + "]" * 600
    resp = await _post_raw(client, f'{{"identifier": "someone", "password": {value}}}')
    assert resp.status_code == 422, resp.text
    assert resp.json()["detail"][0]["loc"] == ["body", "password"]
    assert "[[" not in resp.text


@pytest.mark.parametrize("depth", [3000, 50_000])
async def test_a_value_nested_out_of_reach_is_refused_not_a_500(client, depth):
    """Which refusal depends on Python. 3.12 parses 3,000 levels, so the 422
    handler answers, and there FastAPI's own handler fails. 3.11, which CI and
    the live app run, stops parsing before 1,000 and answers 400."""
    value = "[" * depth + "]" * depth
    resp = await _post_raw(client, f'{{"identifier": "someone", "password": {value}}}')
    assert resp.status_code in (400, 422), resp.text
    assert "[[" not in resp.text
