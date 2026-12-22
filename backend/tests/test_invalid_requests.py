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


@pytest.mark.parametrize(
    "value",
    ['{"x": "\\ud800"}', "[" * 600 + "]" * 600],
    ids=["half a surrogate pair", "nested hundreds deep"],
)
async def test_a_value_that_cannot_be_written_back_is_still_a_422(client, value):
    resp = await _post_raw(client, f'{{"identifier": "someone", "password": {value}}}')
    assert resp.status_code == 422, resp.text
    assert json.loads(resp.text)["detail"][0]["loc"] == ["body", "password"]
