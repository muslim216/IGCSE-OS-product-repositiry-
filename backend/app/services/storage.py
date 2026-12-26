"""File storage behind a backend-agnostic interface.

Uploads are validated here and persisted through a `StorageBackend` — local disk
in development and tests, S3-compatible object storage in production. The
database stores object *keys*, never bytes and never absolute paths, so the same
row resolves whichever backend is configured.

Keys are tenant-scoped (`org/{organization_id}/{random}.ext`), server-generated,
and contain no user-controlled fragment (`SEC-16`). Rows written before task 1.2
hold a bare `{random}.ext` key and still *resolve* under either backend: the key
is whatever the row says, so no key rewrite or migration is needed.

That is about key resolution only, and is not the same as the data being there.
Switching an existing deployment from local disk to S3 does not move any bytes —
every pre-existing file has to be copied into the bucket under its stored key, or
those rows resolve to objects that do not exist. That copy is part of the
production cutover, which is deliberately a separate change from this one;
`STORAGE_BACKEND` stays `local` until it happens.
"""

import asyncio
import contextlib
import logging
import secrets
import shutil
from collections.abc import AsyncIterator, Callable
from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path
from typing import Protocol
from urllib.parse import quote

from fastapi import HTTPException, UploadFile, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.services import heavy_work, pdf_child, pdf_sandbox
from app.services.heavy_work import HEAVY_WORK_BUSY_MESSAGE, HeavyWorkBusy
from app.services.pdf_sandbox import (
    PdfSandboxUnavailable,
    PhotoTooComplex,
    PhotoTooLarge,
    PhotoUnreadable,
)
from app.services.rate_limit import (
    RateLimiter,
    photo_strike_daily_limiter,
    refund_daily_allowance,
    spend_daily_allowance,
    student_upload_daily_limiter,
    upload_daily_limiter,
)

log = logging.getLogger(__name__)

MAX_FILE_BYTES = 20 * 1024 * 1024  # 20 MB per file
ALLOWED_MIMES = {
    "application/pdf": ".pdf",
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
}

# iPhones photograph in HEIC by default, which is most of what students upload.
# The marking pipeline passes the stored mime straight to the Anthropic image
# API, which doesn't accept HEIC — so these are transcoded to JPEG on the way in
# rather than accepted here and failed later.
CONVERT_TO_JPEG = {"image/heic", "image/heif", "image/heic-sequence"}

#: The pixel ceiling for a photo. Its reasoning lives with the child that
#: enforces it (`pdf_child.MAX_IMAGE_PIXELS`). Sent to the photo child on every
#: call, which may lower its own ceiling to this but never raise it.
MAX_IMAGE_PIXELS = pdf_child.MAX_IMAGE_PIXELS

#: How much of a photo is read before the heavy-work lock: enough for
#: `pdf_sandbox.looks_like_heif` to see the whole `ftyp` box, which on an
#: iPhone photo is about 40 bytes. A box longer than this is refused as
#: unreadable, the same as a file that is not a photo.
PHOTO_HEADER_BYTES = 256

#: What a student reads about a photo. Written here, from the photo child's
#: codes: nothing the child sends is ever shown.
PHOTO_UNREADABLE_MESSAGE = "That photo couldn't be read. Try saving it as JPEG and uploading again."
PHOTO_UNSAFE_MESSAGE = (
    "That photo couldn't be read safely. Try saving it as JPEG and uploading again."
)
PHOTO_STRUCK_OUT_MESSAGE = (
    "That photo couldn't be read safely. Save it as JPEG and upload it again."
)
PHOTO_RESOLUTION_MESSAGE = (
    "That photo's resolution is too high to read. Take it at a lower "
    "resolution, or save it as JPEG, and upload it again."
)


class ImageTooLargeError(ValueError):
    """A photo with more pixels than `MAX_IMAGE_PIXELS`. A ValueError, so a
    caller that only knows "this file was refused" still catches it."""


class PhotoUnsafeError(ValueError):
    """A photo that ran into a limit of the photo reader (`pdf_sandbox`). A
    ValueError, so a caller that only knows "this file was refused" still
    catches it, and never retried: the same photo would do the same again.
    `strike` says whether it counts against the student who sent it
    (`pdf_sandbox.PhotoTooComplex`)."""

    job_retryable = False

    def __init__(self, message: str, *, strike: bool = False) -> None:
        super().__init__(message)
        self.strike = strike


#: Every stored file spends one of the workspace's daily allowance (`SA-01`,
#: `SA-07`): the disk is shared, and each upload can start paid AI work.
DAILY_UPLOAD_LIMIT_MESSAGE = (
    "This workspace has reached today's upload limit. It frees up within 24 hours."
)

# Some clients (and Google Drive) report these instead of the canonical type.
MIME_ALIASES = {
    "image/jpg": "image/jpeg",
    "image/pjpeg": "image/jpeg",
    "image/x-png": "image/png",
}


async def _hold_for_photo(mime: str) -> Callable[[], None] | None:
    """The heavy-work lock, if `mime` is a photo that will be decoded, else
    None. Taken before the caller spends any allowance, so a busy refusal
    costs no upload. Raises `HeavyWorkBusy` after `heavy_work.PHOTO_LOCK_WAIT_SECONDS`."""
    if MIME_ALIASES.get(mime, mime) not in CONVERT_TO_JPEG:
        return None
    return await heavy_work.acquire(wait=heavy_work.PHOTO_LOCK_WAIT_SECONDS)


async def _normalize(
    data: bytes, mime: str, *, held: Callable[[], None] | None = None
) -> tuple[bytes, str]:
    """Resolve mime aliases and convert HEIC to JPEG.

    The photo is decoded in the photo child (`services/pdf_sandbox.py`), never
    in this process: the decoder is native code any student reaches with one
    upload, and in here a photo built to make it run away would stop every
    request and job. Bytes that merely claim to be HEIC are refused by their
    signature before any lock is asked for or any child started (`SEC-15`).

    `held` is the heavy-work lock from `_hold_for_photo`, if the caller took
    it; this then owns it and makes sure it is given back in every case.
    Without it, a photo takes the lock here, after its signature is checked.

    Raises ValueError when a claimed HEIC photo is refused: unreadable,
    `ImageTooLargeError`, or `PhotoUnsafeError`. Raises `HeavyWorkBusy` or
    `PdfSandboxUnavailable` when the photo could not be read now, which is
    ours, retried, and never a refusal of the photo.
    """
    mime = MIME_ALIASES.get(mime, mime)
    if mime not in CONVERT_TO_JPEG:
        if held is not None:
            held()
        return data, mime
    release = held
    try:
        if not pdf_sandbox.looks_like_heif(data):
            raise ValueError(PHOTO_UNREADABLE_MESSAGE)
        if release is None:
            release = await _hold_for_photo(mime)
        # From here the sandbox owns the lock and gives it back itself.
        handed, release = release, None
        data = await pdf_sandbox.photo_to_jpeg(data, max_pixels=MAX_IMAGE_PIXELS, held=handed)
    except PhotoTooLarge:
        raise ImageTooLargeError(PHOTO_RESOLUTION_MESSAGE) from None
    except PhotoTooComplex as exc:
        raise PhotoUnsafeError(PHOTO_UNSAFE_MESSAGE, strike=exc.strike) from None
    except PhotoUnreadable:
        raise ValueError(PHOTO_UNREADABLE_MESSAGE) from None
    finally:
        if release is not None:
            release()
    return data, "image/jpeg"


async def photo_strikes_spent(organization_id: int, student_id: int) -> bool:
    """Whether this student's photos ran into the photo reader's limits too
    often today (`rate_limit.photo_strike_daily_limiter`)."""
    return await photo_strike_daily_limiter.is_limited(str(student_id), tenant=organization_id)


async def record_photo_strike(organization_id: int, student_id: int) -> None:
    await photo_strike_daily_limiter.record(str(student_id), tenant=organization_id)


async def _read_capped(file: UploadFile) -> bytes:
    """At most one byte past the cap, so an oversized file is refused having
    read 20 MB of it rather than all of it (`SEC-17`)."""
    data = await file.read(MAX_FILE_BYTES + 1)
    if len(data) > MAX_FILE_BYTES:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, "Files must be 20 MB or smaller")
    return data


def _busy() -> HTTPException:
    return HTTPException(
        status.HTTP_503_SERVICE_UNAVAILABLE,
        HEAVY_WORK_BUSY_MESSAGE,
        headers={"Retry-After": str(round(heavy_work.PHOTO_LOCK_WAIT_SECONDS))},
    )


def _looks_like_webp(data: bytes) -> bool:
    # RIFF container: "RIFF" <4-byte size> "WEBP".
    return data[:4] == b"RIFF" and data[8:12] == b"WEBP"


#: Leading bytes each accepted format must actually start with. The declared
#: Content-Type comes from the client and is trivially forged, so it decides
#: nothing on its own — a .exe announced as image/png would otherwise be stored
#: and handed back under that type. Files are served as attachments with
#: server-generated names, so this is defence in depth rather than the only
#: thing standing between a bad upload and a browser.
_MAGIC: dict[str, tuple[bytes, ...]] = {
    "application/pdf": (b"%PDF",),
    "image/jpeg": (b"\xff\xd8\xff",),
    "image/png": (b"\x89PNG\r\n\x1a\n",),
}


def content_matches_mime(data: bytes, mime: str) -> bool:
    if mime == "image/webp":
        return _looks_like_webp(data)
    return any(data.startswith(prefix) for prefix in _MAGIC.get(mime, ()))


def safe_filename(name: str) -> str:
    """Strip anything that could break out of a quoted HTTP header value. The
    original filename is client-supplied metadata (`SEC-16`) and reaches a
    Content-Disposition header in two places — a proxied response and a
    signed URL's presigned parameters — so this is shared rather than
    reimplemented at each call site, where the two copies could drift."""
    cleaned = "".join(c for c in name if c.isprintable() and c not in '"\\\r\n')
    return cleaned[:200] or "download"


def content_disposition(filename: str) -> str:
    """A complete `attachment` Content-Disposition value, safe to put in a
    header.

    HTTP headers are latin-1 encoded, so a perfectly ordinary filename — Arabic,
    Chinese, an emoji — raises `UnicodeEncodeError` when the header is built and
    the download 500s. Starlette's `FileResponse` handled this for us before
    task 1.2 replaced it, so this reimplements what it did: an ASCII-only
    `filename=` that any client understands, plus RFC 5987 `filename*=` carrying
    the real name for clients that read it.
    """
    safe = safe_filename(filename)
    ascii_name = safe.encode("ascii", "replace").decode("ascii").replace("?", "_")
    quoted = quote(safe, safe="")
    return f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{quoted}"


class ObjectNotFoundError(Exception):
    """Raised by a backend's `download` when the key names no object.

    A distinct type so callers (`api/file_responses.py`) can tell "the row
    points at something that no longer exists" — a 404 — apart from every
    other way a backend can fail — a 502. Without this, a stale row or an
    object expired out of a lifecycle policy surfaced as a bare unhandled 500
    with no distinguishing signal in the response or the log line.

    Its message is what a tutor reads when a job needed the file
    (`submission.ai_error`, `extraction_error`), so it is a sentence and not
    the storage key it used to be. The key is on `.key` and in the log line
    written where this is raised.
    """

    #: Read by the job worker (`workers/jobs.py:is_permanent`): a file that is
    #: gone is still gone a minute later, so the job is not retried.
    job_retryable = False

    #: `__str__` below is a fixed sentence, so a failed job may show it.
    safe_to_show = True

    def __init__(self, key: str) -> None:
        super().__init__(key)
        self.key = key
        # Printed under the traceback, so a log of the failed job still names
        # the file, without the key being part of what a tutor is shown.
        self.add_note(f"storage key: {key}")

    def __str__(self) -> str:
        return "An uploaded file this needs is missing from storage"


# --------------------------------------------------------------------------- #
# Backends
# --------------------------------------------------------------------------- #


class StorageBackend(Protocol):
    """The storage contract. Implementations must not assume a filesystem.

    `get_signed_url` is deliberately synchronous — presigning is a local
    signature over the request, not a round trip — and returns None on backends
    that cannot mint one, which is how callers decide between redirecting and
    proxying the bytes themselves.
    """

    async def upload(self, key: str, data: bytes, mime: str) -> None: ...

    async def download(self, key: str) -> bytes: ...

    async def upload_path(self, key: str, path: Path, mime: str) -> None:
        """Store a file from disk without reading it into memory. For files the
        server builds itself and that can be large (a child's data export)."""
        ...

    async def download_to_path(self, key: str, path: Path) -> None:
        """Copy an object to `path` without holding it in memory."""
        ...

    async def delete(self, key: str) -> None: ...

    async def exists(self, key: str) -> bool: ...

    async def list_objects(self) -> list[tuple[str, datetime]]:
        """Every stored key with when it was last written. For the retention
        sweep (`services/retention.py`), which is the only reader."""
        ...

    def get_signed_url(
        self, key: str, *, mime: str, filename: str, expires_in: int
    ) -> str | None: ...


def secure_upload_root() -> None:
    """Create the upload root if it is missing, and close it to everyone but
    its owner.

    Stored files are written world-readable (the default umask), and the PDF
    child runs as its own account (`services/pdf_child.py`). A directory that
    account cannot enter keeps it out of every file under it, including the
    ones written before this existed, without touching each file. Runs when
    the local backend is first built, which is before any PDF child can run:
    a child only ever reads a file that came through this backend.

    Not fatal: a root the API cannot chmod (owned by another user) leaves the
    site working and says so as an ERROR, rather than stopping every upload."""
    root = Path(get_settings().upload_dir)
    try:
        root.mkdir(mode=0o700, parents=True, exist_ok=True)
        root.chmod(0o700)
    except OSError:
        log.exception("could not close the upload root %s to other accounts", root)


class LocalBackend:
    """Files under `UPLOAD_DIR`. The development and test backend.

    Mints no signed URLs: there is no separate origin to redirect to, so callers
    fall back to proxying, which is what they do for sensitive files anyway.
    """

    def __init__(self) -> None:
        secure_upload_root()

    def _path(self, key: str) -> Path:
        root = Path(get_settings().upload_dir)
        target = (root / key).resolve()
        # Keys are server-generated, so this cannot currently trigger. It is
        # here because that guarantee lives in another function: anything that
        # ever lets a stored key escape the root would otherwise become an
        # arbitrary-file read against the API's own filesystem.
        if not target.is_relative_to(root.resolve()):
            raise ValueError("Resolved key escapes the upload root")
        return target

    async def upload(self, key: str, data: bytes, mime: str) -> None:
        def _write() -> None:
            path = self._path(key)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)

        await asyncio.to_thread(_write)

    async def download(self, key: str) -> bytes:
        def _read() -> bytes:
            try:
                return self._path(key).read_bytes()
            except FileNotFoundError:
                log.warning("stored object is missing (local): %s", key)
                raise ObjectNotFoundError(key) from None

        return await asyncio.to_thread(_read)

    async def upload_path(self, key: str, path: Path, mime: str) -> None:
        del mime  # a file on disk keeps no content type; the S3 backend sends it

        def _copy() -> None:
            target = self._path(key)
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(path, target)

        await asyncio.to_thread(_copy)

    async def download_to_path(self, key: str, path: Path) -> None:
        def _copy() -> None:
            try:
                shutil.copyfile(self._path(key), path)
            except FileNotFoundError:
                log.warning("stored object is missing (local): %s", key)
                raise ObjectNotFoundError(key) from None

        await asyncio.to_thread(_copy)

    async def delete(self, key: str) -> None:
        await asyncio.to_thread(lambda: self._path(key).unlink(missing_ok=True))

    async def exists(self, key: str) -> bool:
        return await asyncio.to_thread(lambda: self._path(key).is_file())

    async def list_objects(self) -> list[tuple[str, datetime]]:
        def _walk() -> list[tuple[str, datetime]]:
            root = Path(get_settings().upload_dir)
            if not root.is_dir():
                return []
            found = []
            for path in root.rglob("*"):
                try:
                    if not path.is_file():
                        continue
                    written = path.stat().st_mtime
                except OSError:
                    # Gone or unreadable since the walk saw it: not ours to judge.
                    continue
                found.append(
                    (
                        path.relative_to(root).as_posix(),
                        datetime.fromtimestamp(written, timezone.utc),
                    )
                )
            return found

        return await asyncio.to_thread(_walk)

    def get_signed_url(self, key: str, *, mime: str, filename: str, expires_in: int) -> str | None:
        return None


class S3Backend:
    """Any S3-compatible object store — AWS S3, Cloudflare R2, MinIO.

    boto3 is synchronous, so every call that touches the network is dispatched
    to a thread (`BE-13`). The client is built once per process and is
    thread-safe for these operations.
    """

    def __init__(self) -> None:
        import boto3
        from botocore.config import Config

        settings = get_settings()
        self._bucket = settings.s3_bucket
        self._client = boto3.client(
            "s3",
            endpoint_url=settings.s3_endpoint_url or None,
            region_name=settings.s3_region,
            aws_access_key_id=settings.s3_access_key_id,
            aws_secret_access_key=settings.s3_secret_access_key,
            config=Config(
                # R2 and MinIO reject the newer checksum headers boto3 sends
                # by default; s3v4 is the signature every S3-compatible store
                # accepts.
                signature_version="s3v4",
                # Every call runs inside asyncio.to_thread on the loop's
                # shared default thread pool — the same pool local-disk writes
                # and other file work use. Without an explicit ceiling, a
                # hanging endpoint holds a thread for botocore's 60s default,
                # and enough concurrent stuck calls starve unrelated
                # to_thread work too. Fail fast instead.
                connect_timeout=5,
                read_timeout=10,
                retries={"max_attempts": 2},
            ),
        )

    async def upload(self, key: str, data: bytes, mime: str) -> None:
        await asyncio.to_thread(
            self._client.put_object,
            Bucket=self._bucket,
            Key=key,
            Body=data,
            ContentType=mime,
        )

    async def download(self, key: str) -> bytes:
        def _get() -> bytes:
            from botocore.exceptions import ClientError

            try:
                response = self._client.get_object(Bucket=self._bucket, Key=key)
            except ClientError as exc:
                if exc.response.get("Error", {}).get("Code") in ("NoSuchKey", "404"):
                    log.warning("stored object is missing (s3): %s", key)
                    raise ObjectNotFoundError(key) from None
                raise
            body: bytes = response["Body"].read()
            return body

        return await asyncio.to_thread(_get)

    async def upload_path(self, key: str, path: Path, mime: str) -> None:
        await asyncio.to_thread(
            self._client.upload_file,
            str(path),
            self._bucket,
            key,
            ExtraArgs={"ContentType": mime},
        )

    async def download_to_path(self, key: str, path: Path) -> None:
        def _get() -> None:
            from botocore.exceptions import ClientError

            try:
                self._client.download_file(self._bucket, key, str(path))
            except ClientError as exc:
                if exc.response.get("Error", {}).get("Code") in ("NoSuchKey", "404"):
                    log.warning("stored object is missing (s3): %s", key)
                    raise ObjectNotFoundError(key) from None
                raise

        await asyncio.to_thread(_get)

    async def delete(self, key: str) -> None:
        await asyncio.to_thread(self._client.delete_object, Bucket=self._bucket, Key=key)

    async def list_objects(self) -> list[tuple[str, datetime]]:
        def _list() -> list[tuple[str, datetime]]:
            pages = self._client.get_paginator("list_objects_v2").paginate(Bucket=self._bucket)
            return [
                (item["Key"], item["LastModified"])
                for page in pages
                for item in page.get("Contents", [])
            ]

        return await asyncio.to_thread(_list)

    async def exists(self, key: str) -> bool:
        def _head() -> bool:
            from botocore.exceptions import ClientError

            try:
                self._client.head_object(Bucket=self._bucket, Key=key)
            except ClientError as exc:
                # Only a confirmed "not found" means the object is absent.
                # Anything else — a permissions failure, a misconfigured
                # bucket, throttling — is a real fault and must not be
                # reported as the same thing an absent key would report.
                code = exc.response.get("Error", {}).get("Code")
                if code in ("404", "NoSuchKey", "NotFound"):
                    return False
                raise
            return True

        return await asyncio.to_thread(_head)

    def get_signed_url(self, key: str, *, mime: str, filename: str, expires_in: int) -> str | None:
        # Content-Disposition is signed in rather than trusted from the store,
        # so a file cannot be served inline under a name the uploader chose.
        url: str = self._client.generate_presigned_url(
            "get_object",
            Params={
                "Bucket": self._bucket,
                "Key": key,
                "ResponseContentType": mime,
                "ResponseContentDisposition": content_disposition(filename),
            },
            ExpiresIn=expires_in,
        )
        return url


@lru_cache
def get_storage() -> StorageBackend:
    """The configured backend. Cached per process: constructing the S3 client
    opens no connection, but rebuilding it per request would re-read config and
    re-resolve credentials on every upload."""
    if get_settings().storage_backend == "s3":
        return S3Backend()
    return LocalBackend()


# --------------------------------------------------------------------------- #
# Keys
# --------------------------------------------------------------------------- #


def new_key(organization_id: int, mime: str) -> str:
    """A tenant-scoped, unguessable, server-generated object key (`SEC-16`).

    The organization prefix is what makes a bucket policy or lifecycle rule able
    to talk about one tenant's objects. It is a namespace, not an access
    control: authorization is still enforced per request against the row that
    references the key.
    """
    return f"org/{organization_id}/{secrets.token_hex(16)}{ALLOWED_MIMES[mime]}"


def new_export_key(organization_id: int) -> str:
    """The key of a child's data export: tenant-scoped, server-generated
    (`SEC-16`), and deliberately NOT of the shape the retention sweep treats as
    an upload, so that sweep never touches it — the export's own expiry owns its
    life (`services/data_export.py`)."""
    return f"org/{organization_id}/exports/{secrets.token_hex(16)}.zip"


# --------------------------------------------------------------------------- #
# Public API
# --------------------------------------------------------------------------- #


def check_file_count(files: list[UploadFile] | None) -> None:
    """One hand-in carries at most `MAX_FILES_PER_UPLOAD` files. Without it a
    single request stored as many as it sent and each one went to marking
    (`SA-07`, `SR-F`)."""
    ceiling = get_settings().max_files_per_upload
    if files and len(files) > ceiling:
        raise HTTPException(
            status.HTTP_413_CONTENT_TOO_LARGE,
            f"Up to {ceiling} files can be added at a time.",
        )


#: A daily allowance this upload spent: the limiter and the student, or None
#: for the workspace's own. Kept so it can be given back.
_Spent = tuple[RateLimiter, int | None]


async def _refuse_photo_before_the_lock(
    header: bytes, *, organization_id: int, student_id: int | None
) -> None:
    """A photo's header is read, and its signature checked, before it waits
    for the heavy-work lock or spends an allowance: a file that is not a photo
    is refused at once and never holds up anyone else's. `_normalize` checks
    the whole body again under the lock.

    The strike check and the strike's recording are a check then a count, not
    one step: uploads sent in parallel can all pass the check before any of
    them is counted. That is bounded, since the heavy-work lock lets one photo
    through at a time and the student's daily upload allowance caps how many
    they send at all. A tutor's uploads have no strike counter (`student_id`
    is None); they are bounded by the workspace's daily upload allowance."""
    if not pdf_sandbox.looks_like_heif(header):
        raise HTTPException(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, PHOTO_UNREADABLE_MESSAGE)
    if student_id is not None and await photo_strikes_spent(organization_id, student_id):
        log.warning(
            "photo refused unread: student %s (organization %s) reached today's limit "
            "of photos the reader had to stop",
            student_id,
            organization_id,
        )
        raise HTTPException(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, PHOTO_STRUCK_OUT_MESSAGE)


async def _spend_upload_allowances(organization_id: int, student_id: int | None) -> list[_Spent]:
    """A student's own cap first, so one student spending theirs leaves the
    workspace's allowance for everyone else (`student_id`, from the routes a
    student hands work in through). Raises 429 if either is used up. Returns
    what it spent, for `_give_back`."""
    spent: list[_Spent] = []
    if student_id is not None:
        if not await spend_daily_allowance(
            student_upload_daily_limiter, organization_id, key=student_id
        ):
            raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, DAILY_UPLOAD_LIMIT_MESSAGE)
        spent.append((student_upload_daily_limiter, student_id))
    if not await spend_daily_allowance(upload_daily_limiter, organization_id):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, DAILY_UPLOAD_LIMIT_MESSAGE)
    spent.append((upload_daily_limiter, None))
    return spent


async def _give_back(spent: list[_Spent], organization_id: int) -> None:
    """A refusal that was ours, not the uploader's (the heavy-work lock busy,
    no file reader could start), costs no allowance: give back what it spent."""
    for limiter, key in spent:
        await refund_daily_allowance(limiter, organization_id, key=key)


async def _normalize_upload(
    data: bytes,
    mime: str,
    *,
    held: Callable[[], None] | None,
    spent: list[_Spent],
    organization_id: int,
    student_id: int | None,
) -> tuple[bytes, str]:
    """`_normalize`, with each refusal turned into what the uploader sees."""
    try:
        return await _normalize(data, mime, held=held)
    except ImageTooLargeError as exc:
        raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, str(exc)) from None
    except PhotoUnsafeError as exc:
        if exc.strike and student_id is not None:
            await record_photo_strike(organization_id, student_id)
        raise HTTPException(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, str(exc)) from None
    except ValueError as exc:
        raise HTTPException(status.HTTP_415_UNSUPPORTED_MEDIA_TYPE, str(exc)) from None
    except (PdfSandboxUnavailable, HeavyWorkBusy):
        # No reader could take it just now: ours, not the photo's. Logged where
        # it happened, in `pdf_sandbox`; the allowance goes back.
        await _give_back(spent, organization_id)
        raise _busy() from None


async def save_upload(
    file: UploadFile, *, organization_id: int, student_id: int | None = None
) -> tuple[str, str, str]:
    """Persist an uploaded file; returns (object_key, original_name, mime)."""
    mime = MIME_ALIASES.get(file.content_type or "", file.content_type or "")
    if mime not in ALLOWED_MIMES and mime not in CONVERT_TO_JPEG:
        raise HTTPException(
            status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            "Only PDF, JPEG, PNG, WebP and iPhone (HEIC) files are accepted",
        )
    if mime in CONVERT_TO_JPEG:
        # Only the start of a photo before the lock: a request refused by its
        # signature, or waiting in line, never holds its body in memory.
        header = await file.read(PHOTO_HEADER_BYTES)
        await file.seek(0)
        await _refuse_photo_before_the_lock(
            header, organization_id=organization_id, student_id=student_id
        )
    # A photo is decoded under the heavy-work lock, asked for before either
    # allowance below is spent, so "busy, try again" costs the student nothing.
    try:
        release = await _hold_for_photo(mime)
    except HeavyWorkBusy:
        raise _busy() from None
    try:
        spent = await _spend_upload_allowances(organization_id, student_id)
        # A photo's body is read only now: paid for, and holding the lock, so
        # at most one photo body is in memory at a time. The size cap applies
        # to these source bytes, before anything decodes them (`SEC-17`).
        data = await _read_capped(file)
        # From here `_normalize` owns the lock and makes sure it is given back.
        held, release = release, None
        data, mime = await _normalize_upload(
            data,
            mime,
            held=held,
            spent=spent,
            organization_id=organization_id,
            student_id=student_id,
        )
    finally:
        if release is not None:
            release()
    if not content_matches_mime(data, mime):
        raise HTTPException(
            status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            "This file's contents don't match its type — re-export it as a PDF or image "
            "and try again",
        )
    return await _write(data, mime, file.filename or "upload", organization_id)


async def save_bytes(
    data: bytes, mime: str, filename: str, *, organization_id: int, counted: bool = True
) -> tuple[str, str, str]:
    """Persist raw bytes fetched from an external source (e.g. a Google Drive
    attachment) under the same validation and layout as a direct upload.
    Raises ValueError (not HTTPException) since callers may be background
    jobs rather than requests. A photo that could not be read *now* (the
    heavy-work lock busy, no child could start) raises `HeavyWorkBusy` or
    `PdfSandboxUnavailable` instead, which a job retries rather than treating
    the file as refused, and gives back the allowance it spent."""
    # Cap the *source* bytes before _normalize, which may decode and re-encode
    # a HEIC. Checking only afterwards would both let an arbitrarily large photo
    # through the decoder and measure the (smaller) transcoded JPEG instead.
    if len(data) > MAX_FILE_BYTES:
        raise ValueError("File exceeds the 20 MB limit")
    # `counted=False` only for pieces the server cuts from a file it already
    # counted (a booklet's papers): the allowance is for what comes in.
    if counted and not await spend_daily_allowance(upload_daily_limiter, organization_id):
        raise ValueError(DAILY_UPLOAD_LIMIT_MESSAGE)
    try:
        data, mime = await _normalize(data, mime)
    except (PdfSandboxUnavailable, HeavyWorkBusy):
        if counted:
            await refund_daily_allowance(upload_daily_limiter, organization_id)
        raise
    if mime not in ALLOWED_MIMES:
        raise ValueError(f"Unsupported file type: {mime}")
    if len(data) > MAX_FILE_BYTES:
        raise ValueError("File exceeds the 20 MB limit")
    if not content_matches_mime(data, mime):
        raise ValueError(f"File contents do not match the declared type: {mime}")
    return await _write(data, mime, filename, organization_id)


async def _write(
    data: bytes, mime: str, filename: str, organization_id: int
) -> tuple[str, str, str]:
    key = new_key(organization_id, mime)
    await get_storage().upload(key, data, mime)
    return key, filename, mime


async def discard_uploads(saved: list[tuple[str, str, str]]) -> None:
    """Remove uploads written for a hand-in that was then refused.

    Hand-ins write their files before taking the attempt's row lock, so a class
    does not queue behind one another's file I/O; every path that refuses after
    that point owns this cleanup, because an object with no row pointing at it
    is invisible and can never be found again (the retention sweep is the
    backstop, a month later). One failed delete does not stop the rest."""
    for key, _name, _mime in saved:
        try:
            await delete_file(key)
        except Exception:  # noqa: BLE001 — the others still go; the sweep gets this one
            log.exception("could not delete refused upload %s", key)


async def _abandon(db: AsyncSession, saved: list[tuple[str, str, str]]) -> None:
    try:
        await db.rollback()
    finally:
        await discard_uploads(saved)


@contextlib.asynccontextmanager
async def discarded_unless_kept(db: AsyncSession) -> AsyncIterator[list[tuple[str, str, str]]]:
    """Hold a hand-in's saved uploads; on any way out of the block (a refusal, a
    later file rejected, the client gone) roll the session back and delete
    them. The rollback first, so a row lock is released before file I/O; the
    files go even if the rollback fails; one shield over both, so a second
    cancellation cannot cut the cleanup short.

    The block ends just BEFORE the commit, never around it: a commit that fails
    ambiguously (the connection lost after the server committed) may have given
    the files their rows, and deleting them then loses a student's pages. A
    failed commit leaves its files to the retention sweep instead."""
    saved: list[tuple[str, str, str]] = []
    try:
        yield saved
    except BaseException:
        await asyncio.shield(_abandon(db, saved))
        raise


async def delete_file(key: str) -> None:
    """Remove a stored object, tolerating one that is already gone.

    Used to undo writes when a later step in the same request fails — an object
    with no row pointing at it is invisible and can never be cleaned up.
    """
    await get_storage().delete(key)


async def read_file(key: str) -> bytes:
    return await get_storage().download(key)


def signed_url(key: str, *, mime: str, filename: str) -> str | None:
    """A short-lived download URL, or None if the backend cannot mint one.

    Minted per request and only after the caller's authorization check has
    passed (threat review F3). Never cache the result, never reuse it across
    requests, and never log it — a signed URL is a bearer credential.
    """
    return get_storage().get_signed_url(
        key,
        mime=mime,
        filename=filename,
        expires_in=get_settings().signed_url_ttl_seconds,
    )
