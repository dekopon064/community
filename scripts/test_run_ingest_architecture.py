"""운영 ingest CLI 테스트. 실제 HTTP·DB·Anthropic API를 쓰지 않는다."""

from __future__ import annotations

import inspect
import io
import json
import os
import unittest
from contextlib import redirect_stderr, redirect_stdout
from types import SimpleNamespace
from unittest.mock import patch

import run_ingest_architecture as cli
from ingest.ai_worker import (
    AI_DISABLED,
    AI_NO_JOBS,
    AI_PROCESSED,
    AI_SKIPPED_NOT_CONFIGURED,
    AI_SKIPPED_SOURCE_INCOMPLETE,
    AI_STATE_UNKNOWN,
    AiWorkerResult,
)
from ingest.orchestrator import SourceRunResult
from ingest.run import IngestArchitectureResult
from ingest.source_identity import CANONICAL_CONTENT_SOURCE, CANONICAL_POLICY_SOURCE
from ingest.http_client import HttpStatusError
from ingest.http_client import HttpClient
from ingest.store import MemoryIngestStore

COMPLETE = SourceRunResult(
    CANONICAL_POLICY_SOURCE,
    status="complete",
    stop_reason="empty_batch",
    batches_ok=1,
    http_request_count=1,
    bootstrap_complete=True,
)


def _result(
    source: SourceRunResult = COMPLETE,
    ai: AiWorkerResult | None = None,
    exit_code: int = 0,
) -> IngestArchitectureResult:
    return IngestArchitectureResult(
        exit_code=exit_code,
        source_results=(source,),
        ai=ai or AiWorkerResult(status=AI_DISABLED),
    )


class CliExitMatrixTests(unittest.TestCase):
    def test_source_complete_ai_off(self) -> None:
        self.assertEqual(cli.cli_exit_code(_result(), run_ai=False), 0)

    def test_ai_processed_clean(self) -> None:
        self.assertEqual(
            cli.cli_exit_code(
                _result(ai=AiWorkerResult(status=AI_PROCESSED, claimed=0)),
                run_ai=True,
            ),
            0,
        )

    def test_nonzero_cases(self) -> None:
        cases = [
            SourceRunResult(
                CANONICAL_POLICY_SOURCE,
                status="incomplete",
                stop_reason="max_pages",
                batches_ok=1,
                http_request_count=1,
                bootstrap_complete=False,
            ),
            SourceRunResult(
                CANONICAL_POLICY_SOURCE,
                status="failed",
                stop_reason="http_403",
                batches_ok=0,
                http_request_count=1,
                bootstrap_complete=False,
            ),
            SourceRunResult(
                CANONICAL_POLICY_SOURCE,
                status="incomplete",
                stop_reason="finish_failed",
                batches_ok=1,
                http_request_count=1,
                bootstrap_complete=False,
            ),
            SourceRunResult(
                CANONICAL_POLICY_SOURCE,
                status="incomplete",
                stop_reason="lease_lost",
                batches_ok=1,
                http_request_count=1,
                bootstrap_complete=False,
            ),
            SourceRunResult(
                CANONICAL_POLICY_SOURCE,
                status="incomplete",
                stop_reason="lease_held",
                batches_ok=0,
                http_request_count=0,
                bootstrap_complete=False,
                skipped=True,
            ),
            SourceRunResult(
                CANONICAL_POLICY_SOURCE,
                status="failed",
                stop_reason="source_disabled",
                batches_ok=0,
                http_request_count=0,
                bootstrap_complete=False,
                skipped=True,
            ),
        ]
        for source in cases:
            self.assertEqual(cli.cli_exit_code(_result(source=source), run_ai=False), 1)

        self.assertEqual(
            cli.cli_exit_code(
                _result(ai=AiWorkerResult(status=AI_SKIPPED_SOURCE_INCOMPLETE)),
                run_ai=True,
            ),
            1,
        )
        self.assertEqual(
            cli.cli_exit_code(
                _result(ai=AiWorkerResult(status=AI_SKIPPED_NOT_CONFIGURED)),
                run_ai=True,
            ),
            1,
        )
        self.assertEqual(
            cli.cli_exit_code(
                _result(ai=AiWorkerResult(status=AI_DISABLED)),
                run_ai=True,
            ),
            1,
        )
        self.assertEqual(
            cli.cli_exit_code(
                _result(ai=AiWorkerResult(status=AI_STATE_UNKNOWN, state_unknown=1)),
                run_ai=True,
            ),
            1,
        )
        self.assertEqual(
            cli.cli_exit_code(
                _result(ai=AiWorkerResult(status=AI_PROCESSED, retried=1, claimed=1)),
                run_ai=True,
            ),
            1,
        )
        self.assertEqual(
            cli.cli_exit_code(
                _result(ai=AiWorkerResult(status=AI_PROCESSED, failed=1, claimed=1)),
                run_ai=True,
            ),
            1,
        )


class CliArgumentTests(unittest.TestCase):
    def test_probe_rejects_missing_approval_and_ingest_or_ai_options(self) -> None:
        cases = [
            ["--source", CANONICAL_CONTENT_SOURCE, "--probe-one-page"],
            ["--source", CANONICAL_CONTENT_SOURCE, "--execute", "--probe-one-page", "--canary-one-page"],
            ["--source", CANONICAL_CONTENT_SOURCE, "--execute", "--probe-one-page", "--run-ai", "--ai-limit", "1"],
        ]
        for args in cases:
            with self.subTest(args=args), redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit) as caught:
                    cli.main(args)
            self.assertEqual(caught.exception.code, 2)

    def test_probe_reads_one_page_without_db_or_ai(self) -> None:
        env = {"YOUTH_CONTENT_API_KEY": "local-test-key"}
        batch = SimpleNamespace(items=(1, 2), meta=SimpleNamespace(http_status=200))
        with patch.dict(os.environ, env, clear=True):
            with patch("run_ingest_architecture.create_ingest_client") as db:
                with patch("run_ingest_architecture.run_ingest_architecture") as ingest:
                    with patch("run_ingest_architecture.YouthcenterContentConnector") as connector:
                        connector.return_value.fetch_batch.return_value = batch
                        output = io.StringIO()
                        with redirect_stdout(output):
                            code = cli.main([
                                "--source", CANONICAL_CONTENT_SOURCE,
                                "--execute", "--probe-one-page",
                            ])
        self.assertEqual(code, 0)
        self.assertIn("status=ok http_status=200 items=2 http_requests=0", output.getvalue())
        connector.return_value.fetch_batch.assert_called_once_with(None)
        self.assertEqual(connector.call_args.kwargs["http"].budget, 1)
        self.assertEqual(connector.call_args.kwargs["http"].max_attempts, 1)
        db.assert_not_called()
        ingest.assert_not_called()

    def test_probe_real_connector_makes_exactly_one_fake_http_request(self) -> None:
        calls: list[dict] = []

        def transport(_url, **kwargs):
            calls.append(kwargs)
            payload = json.dumps({"result": {"youthPolicyList": []}}).encode()
            return SimpleNamespace(
                status_code=200, headers={},
                iter_content=lambda **_kw: iter((payload,)), close=lambda: None,
            )

        http = HttpClient(budget=1, max_attempts=1, transport=transport)
        with patch.dict(os.environ, {"YOUTH_CONTENT_API_KEY": "local-test-key"}, clear=True):
            with patch("run_ingest_architecture.HttpClient", return_value=http):
                with patch("run_ingest_architecture.create_ingest_client") as db:
                    with patch("run_ingest_architecture.run_ingest_architecture") as ingest:
                        with redirect_stdout(io.StringIO()) as output:
                            code = cli.main([
                                "--source", CANONICAL_CONTENT_SOURCE,
                                "--execute", "--probe-one-page",
                            ])
        self.assertEqual(code, 0)
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0]["params"]["pageNum"], 1)
        self.assertEqual(calls[0]["params"]["pageSize"], 5)
        self.assertIn("http_requests=1", output.getvalue())
        db.assert_not_called()
        ingest.assert_not_called()

    def test_probe_http_403_fails_without_db_write(self) -> None:
        with patch.dict(os.environ, {"YOUTH_CONTENT_API_KEY": "local-test-key"}, clear=True):
            with patch("run_ingest_architecture.create_ingest_client") as db:
                with patch("run_ingest_architecture.YouthcenterContentConnector") as connector:
                    connector.return_value.fetch_batch.side_effect = HttpStatusError(403)
                    output = io.StringIO()
                    with redirect_stdout(output):
                        code = cli.main([
                            "--source", CANONICAL_CONTENT_SOURCE,
                            "--execute", "--probe-one-page",
                        ])
        self.assertEqual(code, 1)
        self.assertIn("reason=http_403", output.getvalue())
        db.assert_not_called()

    def test_one_page_canary_rejects_ai_options(self) -> None:
        with redirect_stderr(io.StringIO()):
            with self.assertRaises(SystemExit) as caught:
                cli.main([
                    "--source", CANONICAL_POLICY_SOURCE, "--execute",
                    "--canary-one-page", "--run-ai", "--ai-limit", "1",
                ])
        self.assertEqual(caught.exception.code, 2)

    def test_one_page_canary_passes_limit_without_ai(self) -> None:
        env = {
            "SUPABASE_URL": "https://example.invalid",
            "SUPABASE_SERVICE_KEY": "local-test-key",
            "YOUTH_CONTENT_API_KEY": "local-content-key",
        }
        source = SourceRunResult(
            CANONICAL_CONTENT_SOURCE, status="complete",
            stop_reason="canary_page_limit", batches_ok=1,
            http_request_count=1, bootstrap_complete=False,
        )
        with patch.dict(os.environ, env, clear=True):
            with patch("run_ingest_architecture.create_ingest_client", return_value=SimpleNamespace()):
                with patch("run_ingest_architecture.run_ingest_architecture", return_value=_result(source=source)) as run:
                    code = cli.main([
                        "--source", CANONICAL_CONTENT_SOURCE,
                        "--execute", "--canary-one-page",
                    ])
        self.assertEqual(code, 0)
        self.assertEqual(run.call_args.kwargs["page_limit"], 1)
        self.assertFalse(run.call_args.kwargs["run_ai"])
        self.assertEqual(len(run.call_args.kwargs["connectors"]), 1)

    def test_source_is_required_and_single(self) -> None:
        with self.assertRaises(SystemExit) as missing:
            cli.main([])
        self.assertEqual(missing.exception.code, 2)
        with self.assertRaises(SystemExit) as invalid:
            cli.main(["--source", "not_a_source"])
        self.assertEqual(invalid.exception.code, 2)

    def test_run_ai_execute_limit_combinations(self) -> None:
        with self.assertRaises(SystemExit) as no_execute:
            cli.main(["--source", CANONICAL_POLICY_SOURCE, "--run-ai", "--ai-limit", "1"])
        self.assertEqual(no_execute.exception.code, 2)
        with self.assertRaises(SystemExit) as limit_only:
            cli.main(["--source", CANONICAL_POLICY_SOURCE, "--ai-limit", "1"])
        self.assertEqual(limit_only.exception.code, 2)
        with self.assertRaises(SystemExit) as no_limit:
            cli.main(
                ["--source", CANONICAL_POLICY_SOURCE, "--execute", "--run-ai"]
            )
        self.assertEqual(no_limit.exception.code, 2)
        with self.assertRaises(SystemExit) as zero:
            cli.main(
                [
                    "--source",
                    CANONICAL_POLICY_SOURCE,
                    "--execute",
                    "--run-ai",
                    "--ai-limit",
                    "0",
                ]
            )
        self.assertEqual(zero.exception.code, 2)
        with self.assertRaises(SystemExit) as eleven:
            cli.main(
                [
                    "--source",
                    CANONICAL_POLICY_SOURCE,
                    "--execute",
                    "--run-ai",
                    "--ai-limit",
                    "11",
                ]
            )
        self.assertEqual(eleven.exception.code, 2)

    def test_dry_run_has_no_io(self) -> None:
        with patch("run_ingest_architecture.create_ingest_client") as create:
            with patch("run_ingest_architecture.run_ingest_architecture") as run:
                code = cli.main(["--source", CANONICAL_POLICY_SOURCE])
                content = cli.main(["--source", CANONICAL_CONTENT_SOURCE])
        self.assertEqual(code, 0)
        self.assertEqual(content, 0)
        create.assert_not_called()
        run.assert_not_called()

    def test_missing_env_has_no_io(self) -> None:
        with patch("run_ingest_architecture.create_ingest_client") as create:
            with patch("run_ingest_architecture.run_ingest_architecture") as run:
                with patch.dict(os.environ, {}, clear=True):
                    code = cli.main(
                        ["--source", CANONICAL_POLICY_SOURCE, "--execute"]
                    )
        self.assertEqual(code, 1)
        create.assert_not_called()
        run.assert_not_called()

    @patch("ingest.ai_provider.STANDALONE_GENERATION_ENABLED", True)
    def test_missing_ai_provider_has_no_io(self) -> None:
        env = {
            "SUPABASE_URL": "https://example.invalid",
            "SUPABASE_SERVICE_KEY": "local-test-key",
            "YOUTH_API_KEY": "local-youth-key",
        }
        with patch("run_ingest_architecture.create_ingest_client") as create:
            with patch("run_ingest_architecture.run_ingest_architecture") as run:
                with patch.dict(os.environ, env, clear=True):
                    code = cli.main(
                        [
                            "--source",
                            CANONICAL_POLICY_SOURCE,
                            "--execute",
                            "--run-ai",
                            "--ai-limit",
                            "1",
                        ]
                    )
        self.assertEqual(code, 1)
        create.assert_not_called()
        run.assert_not_called()

    @patch("ingest.ai_provider.STANDALONE_GENERATION_ENABLED", True)
    def test_ai_limit_is_passed_through(self) -> None:
        env = {
            "SUPABASE_URL": "https://example.invalid",
            "SUPABASE_SERVICE_KEY": "local-test-key",
            "YOUTH_API_KEY": "local-youth-key",
            "ANTHROPIC_API_KEY": "local-anthropic-key",
            "AI_PROVIDER": "anthropic",
        }
        fake_result = _result(ai=AiWorkerResult(status=AI_PROCESSED, claimed=0))
        for limit in (1, 10):
            with patch(
                "run_ingest_architecture.create_ingest_client",
                return_value=SimpleNamespace(),
            ):
                with patch(
                    "run_ingest_architecture.YouthcenterPolicyConnector",
                    return_value=object(),
                ):
                    with patch(
                        "run_ingest_architecture._load_anthropic_ai_helpers",
                        return_value={
                            "summarize_ko": object(),
                            "translate_ja": object(),
                            "enqueue": object(),
                            "revision_precheck": object(),
                        },
                    ):
                        with patch(
                            "run_ingest_architecture.run_ingest_architecture",
                            return_value=fake_result,
                        ) as run:
                            with patch.dict(os.environ, env, clear=True):
                                code = cli.main(
                                    [
                                        "--source",
                                        CANONICAL_POLICY_SOURCE,
                                        "--execute",
                                        "--run-ai",
                                        "--ai-limit",
                                        str(limit),
                                    ]
                                )
            self.assertEqual(code, 0)
            self.assertEqual(run.call_args.kwargs["ai_limit"], limit)
            self.assertTrue(run.call_args.kwargs["run_ai"])


SECRET_MARKER = "svc-secret-marker-DoNotLog"
URL_QUERY_MARKER = "apiKeyNm=secret-query-marker"
PAYLOAD_MARKER = "cli-payload-marker-XYZ"
EXECUTE_ARGV = ["--source", CANONICAL_POLICY_SOURCE, "--execute"]
EXECUTE_ENV = {
    "SUPABASE_URL": "https://example.invalid",
    "SUPABASE_SERVICE_KEY": "local-test-key",
    "YOUTH_API_KEY": "local-youth-key",
}
AI_ENV = {
    **EXECUTE_ENV,
    "ANTHROPIC_API_KEY": "local-anthropic-key",
    "AI_PROVIDER": "anthropic",
}


def _secret_error() -> RuntimeError:
    return RuntimeError(f"{SECRET_MARKER} {URL_QUERY_MARKER} {PAYLOAD_MARKER}")


class CliExecutionBoundaryTests(unittest.TestCase):
    def _run(
        self,
        argv: list[str],
        env: dict[str, str] | None = None,
    ) -> tuple[int, str, str]:
        stdout = io.StringIO()
        stderr = io.StringIO()
        with redirect_stdout(stdout), redirect_stderr(stderr):
            with patch.dict(os.environ, env if env is not None else EXECUTE_ENV, clear=True):
                code = cli.main(argv)
        return code, stdout.getvalue(), stderr.getvalue()

    def _assert_fixed_failure(self, stdout: str, stderr: str) -> None:
        self.assertEqual(stderr.strip(), cli.EXECUTION_FAILED_MESSAGE)
        self.assertEqual(stdout, "")
        blob = stdout + stderr
        self.assertNotIn("Traceback", blob)
        for marker in (SECRET_MARKER, URL_QUERY_MARKER, PAYLOAD_MARKER):
            self.assertNotIn(marker, blob)

    def test_create_client_secret_exception_is_swallowed(self) -> None:
        with patch(
            "run_ingest_architecture.create_ingest_client",
            side_effect=_secret_error(),
        ) as create:
            with patch("run_ingest_architecture.YouthcenterPolicyConnector") as connector:
                with patch("run_ingest_architecture._load_anthropic_ai_helpers") as helpers:
                    with patch("run_ingest_architecture.run_ingest_architecture") as run:
                        code, stdout, stderr = self._run(EXECUTE_ARGV)
        self.assertEqual(code, 1)
        self._assert_fixed_failure(stdout, stderr)
        create.assert_called_once()
        connector.assert_not_called()
        helpers.assert_not_called()
        run.assert_not_called()

    def test_connector_exception_does_not_run(self) -> None:
        with patch(
            "run_ingest_architecture.create_ingest_client",
            return_value=SimpleNamespace(),
        ):
            with patch(
                "run_ingest_architecture.YouthcenterPolicyConnector",
                side_effect=_secret_error(),
            ):
                with patch("run_ingest_architecture._load_anthropic_ai_helpers") as helpers:
                    with patch("run_ingest_architecture.run_ingest_architecture") as run:
                        code, stdout, stderr = self._run(EXECUTE_ARGV)
        self.assertEqual(code, 1)
        self._assert_fixed_failure(stdout, stderr)
        helpers.assert_not_called()
        run.assert_not_called()

    @patch("ingest.ai_provider.STANDALONE_GENERATION_ENABLED", True)
    def test_anthropic_loader_failure_has_no_fallback(self) -> None:
        argv = [
            "--source",
            CANONICAL_POLICY_SOURCE,
            "--execute",
            "--run-ai",
            "--ai-limit",
            "1",
        ]
        with patch(
            "run_ingest_architecture.create_ingest_client",
            return_value=SimpleNamespace(),
        ):
            with patch(
                "run_ingest_architecture.YouthcenterPolicyConnector",
                return_value=object(),
            ):
                with patch(
                    "run_ingest_architecture._load_anthropic_ai_helpers",
                    side_effect=_secret_error(),
                ):
                    with patch("run_ingest_architecture.run_ingest_architecture") as run:
                        code, stdout, stderr = self._run(argv, env=AI_ENV)
        self.assertEqual(code, 1)
        self._assert_fixed_failure(stdout, stderr)
        run.assert_not_called()

    def test_architecture_exception_is_not_retried(self) -> None:
        with patch(
            "run_ingest_architecture.create_ingest_client",
            return_value=SimpleNamespace(),
        ):
            with patch(
                "run_ingest_architecture.YouthcenterPolicyConnector",
                return_value=object(),
            ):
                with patch(
                    "run_ingest_architecture.run_ingest_architecture",
                    side_effect=_secret_error(),
                ) as run:
                    code, stdout, stderr = self._run(EXECUTE_ARGV)
        self.assertEqual(code, 1)
        self._assert_fixed_failure(stdout, stderr)
        self.assertEqual(run.call_count, 1)

    def test_summary_exception_is_secret_safe(self) -> None:
        with patch(
            "run_ingest_architecture.create_ingest_client",
            return_value=SimpleNamespace(),
        ):
            with patch(
                "run_ingest_architecture.YouthcenterPolicyConnector",
                return_value=object(),
            ):
                with patch(
                    "run_ingest_architecture.run_ingest_architecture",
                    return_value=_result(),
                ) as run:
                    with patch(
                        "run_ingest_architecture._print_summary",
                        side_effect=_secret_error(),
                    ):
                        code, stdout, stderr = self._run(EXECUTE_ARGV)
        self.assertEqual(code, 1)
        self._assert_fixed_failure(stdout, stderr)
        self.assertEqual(run.call_count, 1)

    def test_argparse_error_still_exits_two(self) -> None:
        stdout = io.StringIO()
        stderr = io.StringIO()
        with redirect_stdout(stdout), redirect_stderr(stderr):
            with self.assertRaises(SystemExit) as caught:
                cli.main(["--source", "not_a_source"])
        self.assertEqual(caught.exception.code, 2)
        blob = stdout.getvalue() + stderr.getvalue()
        self.assertNotIn(cli.EXECUTION_FAILED_MESSAGE, blob)
        for marker in (SECRET_MARKER, URL_QUERY_MARKER, PAYLOAD_MARKER):
            self.assertNotIn(marker, blob)

    def test_missing_env_and_dry_run_contracts(self) -> None:
        with patch("run_ingest_architecture.create_ingest_client") as create:
            with patch("run_ingest_architecture.run_ingest_architecture") as run:
                missing_code, missing_out, missing_err = self._run(
                    EXECUTE_ARGV, env={}
                )
                dry_code, dry_out, dry_err = self._run(
                    ["--source", CANONICAL_POLICY_SOURCE], env={}
                )
        self.assertEqual(missing_code, 1)
        self.assertIn("missing required environment variables", missing_err)
        self.assertEqual(missing_out, "")
        self.assertEqual(dry_code, 0)
        self.assertIn("ingest dry-run", dry_out)
        self.assertEqual(dry_err, "")
        create.assert_not_called()
        run.assert_not_called()

    def test_happy_path_summary_and_exit_zero(self) -> None:
        with patch(
            "run_ingest_architecture.create_ingest_client",
            return_value=SimpleNamespace(),
        ):
            with patch(
                "run_ingest_architecture.YouthcenterPolicyConnector",
                return_value=object(),
            ):
                with patch(
                    "run_ingest_architecture.run_ingest_architecture",
                    return_value=_result(),
                ) as run:
                    code, stdout, stderr = self._run(EXECUTE_ARGV)
        self.assertEqual(code, 0)
        self.assertIn("ingest source=", stdout)
        self.assertIn("ingest exit=0", stdout)
        self.assertEqual(stderr, "")
        self.assertEqual(run.call_count, 1)
        self.assertIn("ordering=ok", stdout)


class CliOrderingSummaryTests(unittest.TestCase):
    def test_configured_range_complete_is_success(self) -> None:
        source = SourceRunResult(
            CANONICAL_POLICY_SOURCE,
            status="complete",
            stop_reason="configured_range_complete",
            batches_ok=10,
            http_request_count=10,
            bootstrap_complete=True,
        )
        self.assertEqual(cli.cli_exit_code(_result(source=source), run_ai=False), 0)

    def test_ordering_tokens_are_deterministic(self) -> None:
        cases = [
            (frozenset(), "ordering=ok"),
            (frozenset({"missing_stamp"}), "ordering=missing_stamp"),
            (frozenset({"non_monotonic_stamp"}), "ordering=non_monotonic_stamp"),
            (
                frozenset({"non_monotonic_stamp", "missing_stamp"}),
                "ordering=missing_stamp,non_monotonic_stamp",
            ),
        ]
        for diagnostics, token in cases:
            source = SourceRunResult(
                CANONICAL_POLICY_SOURCE,
                status="complete",
                stop_reason="bootstrap_range_complete",
                batches_ok=5,
                http_request_count=5,
                bootstrap_complete=True,
                ordering_diagnostics=diagnostics,
            )
            stdout = io.StringIO()
            with redirect_stdout(stdout):
                cli._print_summary(_result(source=source), run_ai=False, exit_code=0)
            text = stdout.getvalue()
            self.assertIn(token, text)
            self.assertNotIn(" ", token.split("=", 1)[1].replace(",", ""))
            for marker in (SECRET_MARKER, URL_QUERY_MARKER, PAYLOAD_MARKER):
                self.assertNotIn(marker, text)
            self.assertNotIn("plcyNo", text)
            self.assertNotIn("https://", text)


class _SpyMemoryStore(MemoryIngestStore):
    def __init__(self) -> None:
        super().__init__()
        self.get_source_calls = 0
        self.start_calls = 0

    def get_source(self, source_id: str):  # type: ignore[no-untyped-def]
        self.get_source_calls += 1
        return super().get_source(source_id)

    def start_ingest_run(self, *args, **kwargs):  # type: ignore[no-untyped-def]
        self.start_calls += 1
        return super().start_ingest_run(*args, **kwargs)


class _MissingOrderingConnector:
    canonical_source_id = CANONICAL_POLICY_SOURCE

    def fetch_batch(self, checkpoint):  # type: ignore[no-untyped-def]
        raise AssertionError("youth_api_called")


class _InvalidOrderingConnector:
    canonical_source_id = CANONICAL_POLICY_SOURCE
    ordering_capability = "guaranteed_descending"

    def fetch_batch(self, checkpoint):  # type: ignore[no-untyped-def]
        raise AssertionError("youth_api_called")


class CliInvalidCapabilityTests(unittest.TestCase):
    def _run_with_connector(self, connector: object) -> tuple[int, str, str, _SpyMemoryStore]:
        spy = _SpyMemoryStore()
        stdout = io.StringIO()
        stderr = io.StringIO()
        with redirect_stdout(stdout), redirect_stderr(stderr):
            with patch.dict(os.environ, EXECUTE_ENV, clear=True):
                with patch(
                    "run_ingest_architecture.create_ingest_client",
                    return_value=SimpleNamespace(),
                ):
                    with patch(
                        "run_ingest_architecture.SupabaseIngestStore",
                        return_value=spy,
                    ):
                        with patch(
                            "run_ingest_architecture.YouthcenterPolicyConnector",
                            return_value=connector,
                        ):
                            code = cli.main(EXECUTE_ARGV)
        return code, stdout.getvalue(), stderr.getvalue(), spy

    def test_missing_capability_is_secret_safe_cli_failure(self) -> None:
        code, stdout, stderr, spy = self._run_with_connector(_MissingOrderingConnector())
        self.assertEqual(code, 1)
        self.assertEqual(stderr.strip(), cli.EXECUTION_FAILED_MESSAGE)
        self.assertEqual(stdout, "")
        self.assertNotIn("Traceback", stdout + stderr)
        self.assertEqual(spy.get_source_calls, 0)
        self.assertEqual(spy.start_calls, 0)
        for marker in (SECRET_MARKER, URL_QUERY_MARKER, PAYLOAD_MARKER):
            self.assertNotIn(marker, stdout + stderr)

    def test_invalid_capability_is_secret_safe_cli_failure(self) -> None:
        code, stdout, stderr, spy = self._run_with_connector(_InvalidOrderingConnector())
        self.assertEqual(code, 1)
        self.assertEqual(stderr.strip(), cli.EXECUTION_FAILED_MESSAGE)
        self.assertEqual(stdout, "")
        self.assertEqual(spy.get_source_calls, 0)
        self.assertEqual(spy.start_calls, 0)
        self.assertNotIn("guaranteed_descending", stdout + stderr)


POLICY_KEY_MARKER = "cli-policy-key-marker-DoNotLog"
CONTENT_KEY_MARKER = "cli-content-key-marker-DoNotLog"
CONTENT_EXECUTE_ARGV = ["--source", CANONICAL_CONTENT_SOURCE, "--execute"]
CONTENT_COMPLETE = SourceRunResult(
    CANONICAL_CONTENT_SOURCE,
    status="complete",
    stop_reason="empty_batch",
    batches_ok=1,
    http_request_count=1,
    bootstrap_complete=True,
)


class CliCredentialSeparationTests(unittest.TestCase):
    BASE_ENV = {
        "SUPABASE_URL": "https://example.invalid",
        "SUPABASE_SERVICE_KEY": "local-test-key",
    }

    def _run(
        self,
        argv: list[str],
        env: dict[str, str],
    ) -> tuple[int, str, str]:
        stdout = io.StringIO()
        stderr = io.StringIO()
        with redirect_stdout(stdout), redirect_stderr(stderr):
            with patch.dict(os.environ, env, clear=True):
                code = cli.main(argv)
        return code, stdout.getvalue(), stderr.getvalue()

    def _assert_secret_safe(self, stdout: str, stderr: str) -> None:
        blob = stdout + stderr
        self.assertNotIn(POLICY_KEY_MARKER, blob)
        self.assertNotIn(CONTENT_KEY_MARKER, blob)
        self.assertNotIn("apiKeyNm", blob)
        self.assertNotIn("https://www.youthcenter.go.kr", blob)
        self.assertNotIn("youthPolicyList", blob)
        self.assertNotIn("Traceback", blob)

    def test_policy_execute_uses_policy_key_without_content_key(self) -> None:
        env = {**self.BASE_ENV, "YOUTH_API_KEY": POLICY_KEY_MARKER}
        captured: dict[str, str] = {}

        def capture_policy(*_args: object, **kwargs: object) -> object:
            provider = kwargs.get("api_key_provider")
            assert callable(provider)
            captured["value"] = provider()
            return object()

        with patch(
            "run_ingest_architecture.create_ingest_client",
            return_value=SimpleNamespace(),
        ) as create:
            with patch("run_ingest_architecture.SupabaseIngestStore") as store:
                with patch(
                    "run_ingest_architecture.YouthcenterPolicyConnector",
                    side_effect=capture_policy,
                ):
                    with patch(
                        "run_ingest_architecture.YouthcenterContentConnector"
                    ) as content:
                        with patch(
                            "run_ingest_architecture.run_ingest_architecture",
                            return_value=_result(),
                        ) as run:
                            code, stdout, stderr = self._run(EXECUTE_ARGV, env)
        self.assertEqual(code, 0)
        create.assert_called_once()
        store.assert_called_once()
        run.assert_called_once()
        content.assert_not_called()
        self.assertEqual(captured["value"], POLICY_KEY_MARKER)
        self.assertIn("ingest source=", stdout)
        self.assertNotIn("ingest ai=", stdout)
        self._assert_secret_safe(stdout, stderr)

    def test_content_policy_key_only_fails_before_client(self) -> None:
        env = {**self.BASE_ENV, "YOUTH_API_KEY": POLICY_KEY_MARKER}
        with patch("run_ingest_architecture.create_ingest_client") as create:
            with patch("run_ingest_architecture.SupabaseIngestStore") as store:
                with patch(
                    "run_ingest_architecture.YouthcenterContentConnector"
                ) as content:
                    with patch(
                        "run_ingest_architecture.YouthcenterPolicyConnector"
                    ) as policy:
                        with patch(
                            "run_ingest_architecture.run_ingest_architecture"
                        ) as run:
                            code, stdout, stderr = self._run(
                                CONTENT_EXECUTE_ARGV, env
                            )
        self.assertEqual(code, 1)
        self.assertEqual(stderr.strip(), cli.MISSING_CONTENT_KEY_MESSAGE)
        self.assertEqual(stdout, "")
        create.assert_not_called()
        store.assert_not_called()
        content.assert_not_called()
        policy.assert_not_called()
        run.assert_not_called()
        self._assert_secret_safe(stdout, stderr)

    def test_content_key_without_policy_key_configures_content_provider(self) -> None:
        env = {**self.BASE_ENV, "YOUTH_CONTENT_API_KEY": CONTENT_KEY_MARKER}
        captured: dict[str, str] = {}

        def capture_content(*_args: object, **kwargs: object) -> object:
            provider = kwargs.get("api_key_provider")
            assert callable(provider)
            captured["value"] = provider()
            return object()

        with patch(
            "run_ingest_architecture.create_ingest_client",
            return_value=SimpleNamespace(),
        ) as create:
            with patch("run_ingest_architecture.SupabaseIngestStore") as store:
                with patch(
                    "run_ingest_architecture.YouthcenterContentConnector",
                    side_effect=capture_content,
                ):
                    with patch(
                        "run_ingest_architecture.YouthcenterPolicyConnector"
                    ) as policy:
                        with patch(
                            "run_ingest_architecture.run_ingest_architecture",
                            return_value=_result(source=CONTENT_COMPLETE),
                        ) as run:
                            code, stdout, stderr = self._run(
                                CONTENT_EXECUTE_ARGV, env
                            )
        self.assertEqual(code, 0)
        create.assert_called_once()
        store.assert_called_once()
        run.assert_called_once()
        policy.assert_not_called()
        self.assertEqual(captured["value"], CONTENT_KEY_MARKER)
        self.assertIn("source=youthcenter_content", stdout)
        self.assertNotIn("ingest ai=", stdout)
        self._assert_secret_safe(stdout, stderr)

    def test_missing_key_tokens_are_distinct_and_secret_safe(self) -> None:
        with patch("run_ingest_architecture.create_ingest_client") as create:
            with patch("run_ingest_architecture.SupabaseIngestStore") as store:
                with patch("run_ingest_architecture.run_ingest_architecture") as run:
                    policy_code, policy_out, policy_err = self._run(
                        EXECUTE_ARGV, dict(self.BASE_ENV)
                    )
                    content_code, content_out, content_err = self._run(
                        CONTENT_EXECUTE_ARGV, dict(self.BASE_ENV)
                    )
        self.assertEqual(policy_code, 1)
        self.assertEqual(content_code, 1)
        self.assertEqual(policy_err.strip(), cli.MISSING_POLICY_KEY_MESSAGE)
        self.assertEqual(content_err.strip(), cli.MISSING_CONTENT_KEY_MESSAGE)
        self.assertNotEqual(policy_err.strip(), content_err.strip())
        self.assertEqual(policy_out, "")
        self.assertEqual(content_out, "")
        create.assert_not_called()
        store.assert_not_called()
        run.assert_not_called()
        self._assert_secret_safe(policy_out, policy_err)
        self._assert_secret_safe(content_out, content_err)


AI_ONLY_ARGV = ["--ai-only", "--execute", "--ai-limit", "1"]
ANTHROPIC_ENV = {
    "SUPABASE_URL": "https://example.invalid",
    "SUPABASE_SERVICE_KEY": "local-test-key",
    "AI_PROVIDER": "anthropic",
    "ANTHROPIC_API_KEY": "local-anthropic-key",
}


def _ai_only_result(
    *,
    status: str = AI_PROCESSED,
    claimed: int = 1,
    completed: int = 1,
    retried: int = 0,
    failed: int = 0,
    state_unknown: int = 0,
) -> IngestArchitectureResult:
    return IngestArchitectureResult(
        exit_code=0,
        source_results=(),
        ai=AiWorkerResult(
            status=status,
            claimed=claimed,
            completed=completed,
            retried=retried,
            failed=failed,
            state_unknown=state_unknown,
        ),
    )


@patch("ingest.ai_provider.STANDALONE_GENERATION_ENABLED", True)
class CliProviderAndAiOnlyTests(unittest.TestCase):
    def _run(
        self,
        argv: list[str],
        env: dict[str, str],
    ) -> tuple[int, str, str]:
        stdout = io.StringIO()
        stderr = io.StringIO()
        with redirect_stdout(stdout), redirect_stderr(stderr):
            with patch.dict(os.environ, env, clear=True):
                code = cli.main(argv)
        return code, stdout.getvalue(), stderr.getvalue()

    def test_missing_and_invalid_provider_have_no_io(self) -> None:
        base = {
            "SUPABASE_URL": "https://example.invalid",
            "SUPABASE_SERVICE_KEY": "local-test-key",
            "YOUTH_API_KEY": "local-youth-key",
            "GEMINI_API_KEY": "local-gemini-key",
            "ANTHROPIC_API_KEY": "local-anthropic-key",
        }
        with patch("run_ingest_architecture.create_ingest_client") as create:
            with patch("run_ingest_architecture.run_ingest_architecture") as run:
                with patch("run_ingest_architecture.run_ai_only") as ai_only:
                    missing_code, _, missing_err = self._run(
                        [
                            "--source",
                            CANONICAL_POLICY_SOURCE,
                            "--execute",
                            "--run-ai",
                            "--ai-limit",
                            "1",
                        ],
                        {k: v for k, v in base.items() if k != "AI_PROVIDER"},
                    )
                    invalid_code, _, invalid_err = self._run(
                        AI_ONLY_ARGV,
                        {**base, "AI_PROVIDER": "claude"},
                    )
                    gemini_code, _, gemini_err = self._run(
                        AI_ONLY_ARGV,
                        {**base, "AI_PROVIDER": "gemini"},
                    )
        self.assertEqual(missing_code, 1)
        self.assertEqual(invalid_code, 1)
        self.assertEqual(gemini_code, 1)
        self.assertEqual(missing_err.strip(), "missing_ai_provider")
        self.assertEqual(invalid_err.strip(), "invalid_ai_provider")
        self.assertEqual(gemini_err.strip(), "invalid_ai_provider")
        create.assert_not_called()
        run.assert_not_called()
        ai_only.assert_not_called()

    def test_provider_keys_do_not_cross_fall_back(self) -> None:
        supabase = {
            "SUPABASE_URL": "https://example.invalid",
            "SUPABASE_SERVICE_KEY": "local-test-key",
        }
        with patch("run_ingest_architecture.create_ingest_client") as create:
            with patch("run_ingest_architecture.run_ai_only") as ai_only:
                with patch(
                    "run_ingest_architecture._load_anthropic_ai_helpers"
                ) as helpers:
                    anthropic_code, _, anthropic_err = self._run(
                        AI_ONLY_ARGV,
                        {**supabase, "AI_PROVIDER": "anthropic", "GEMINI_API_KEY": "g"},
                    )
                    rejected_code, _, rejected_err = self._run(
                        AI_ONLY_ARGV,
                        {**supabase, "AI_PROVIDER": "gemini", "ANTHROPIC_API_KEY": "a"},
                    )
        self.assertEqual(anthropic_code, 1)
        self.assertEqual(rejected_code, 1)
        self.assertEqual(anthropic_err.strip(), "missing_anthropic_api_key")
        self.assertEqual(rejected_err.strip(), "invalid_ai_provider")
        create.assert_not_called()
        ai_only.assert_not_called()
        helpers.assert_not_called()

    def test_ai_only_does_not_use_youth_env_or_connectors(self) -> None:
        fake = _ai_only_result()
        with patch(
            "run_ingest_architecture.create_ingest_client",
            return_value=SimpleNamespace(),
        ) as create:
            with patch("run_ingest_architecture.SupabaseIngestStore"):
                with patch(
                    "run_ingest_architecture._load_anthropic_ai_helpers",
                    return_value={
                        "summarize_ko": object(),
                        "translate_ja": object(),
                        "enqueue": object(),
                        "revision_precheck": object(),
                    },
                ) as helpers:
                    with patch(
                        "run_ingest_architecture.run_ai_only",
                        return_value=fake,
                    ) as run:
                        with patch(
                            "run_ingest_architecture.YouthcenterPolicyConnector"
                        ) as policy:
                            with patch(
                                "run_ingest_architecture.YouthcenterContentConnector"
                            ) as content:
                                code, stdout, stderr = self._run(
                                    AI_ONLY_ARGV, ANTHROPIC_ENV
                                )
        self.assertEqual(code, 0)
        create.assert_called_once()
        helpers.assert_called_once_with("local-anthropic-key")
        policy.assert_not_called()
        content.assert_not_called()
        self.assertEqual(run.call_args.kwargs["ai_limit"], 1)
        self.assertIsNone(run.call_args.kwargs["target_source_item_id"])
        self.assertIsNone(run.call_args.kwargs["target_revision_hash"])
        self.assertIn("ingest ai=", stdout)
        self.assertIn("ingest exit=0", stdout)
        self.assertNotIn("ingest source=", stdout)
        self.assertEqual(stderr, "")

    def test_targeted_ai_only_passes_exact_target_without_source_ingest(self) -> None:
        target_id = "babb1e07-a8c8-458e-ba07-10979c1726a6"
        revision = "a" * 64
        with patch("run_ingest_architecture.create_ingest_client", return_value=SimpleNamespace()):
            with patch("run_ingest_architecture.SupabaseIngestStore"):
                with patch(
                    "run_ingest_architecture._load_anthropic_ai_helpers",
                    return_value={"summarize_ko": object(), "translate_ja": object(),
                                  "enqueue": object(), "revision_precheck": object()},
                ):
                    with patch("run_ingest_architecture.run_ai_only", return_value=_ai_only_result()) as run:
                        code, _, _ = self._run(
                            AI_ONLY_ARGV + ["--ai-source-item-id", target_id,
                                            "--ai-revision-hash", revision],
                            ANTHROPIC_ENV,
                        )
        self.assertEqual(code, 0)
        self.assertEqual(run.call_args.kwargs["target_source_item_id"], target_id)
        self.assertEqual(run.call_args.kwargs["target_revision_hash"], revision)

    def test_target_requires_ai_only_limit_one_and_valid_revision(self) -> None:
        target_id = "babb1e07-a8c8-458e-ba07-10979c1726a6"
        for args in (
            ["--ai-only", "--execute", "--ai-limit", "2",
             "--ai-source-item-id", target_id, "--ai-revision-hash", "a" * 64],
            ["--ai-only", "--execute", "--ai-limit", "1",
             "--ai-source-item-id", target_id],
            ["--ai-only", "--execute", "--ai-limit", "1",
             "--ai-source-item-id", target_id, "--ai-revision-hash", "BAD"],
        ):
            with self.assertRaises(SystemExit) as caught:
                cli.main(args)
            self.assertEqual(caught.exception.code, 2)

    def test_ai_only_without_source_results_has_no_index_error(self) -> None:
        stdout = io.StringIO()
        result = _ai_only_result(status=AI_NO_JOBS, claimed=0, completed=0)
        with redirect_stdout(stdout):
            code = cli.cli_ai_only_exit_code(result)
            cli._print_ai_only_summary(result, exit_code=code)
        self.assertEqual(code, 0)
        text = stdout.getvalue()
        self.assertIn("작업 내용 없음", text)
        self.assertIn("ai_no_jobs", text)
        self.assertIn("ingest exit=0", text)
        self.assertNotIn("ingest source=", text)
        self.assertEqual(cli.cli_ai_only_exit_code(result, targeted=True), 1)
        self.assertEqual(
            cli.cli_ai_only_exit_code(
                _ai_only_result(status=AI_NO_JOBS, claimed=1, completed=0)
            ),
            1,
        )

    def test_general_ai_only_does_not_hide_processing_errors(self) -> None:
        for result in (
            _ai_only_result(status=AI_PROCESSED, claimed=0, completed=0),
            _ai_only_result(status=AI_PROCESSED, claimed=1, completed=0, retried=1),
            _ai_only_result(status=AI_PROCESSED, claimed=1, completed=0, failed=1),
            _ai_only_result(status=AI_STATE_UNKNOWN, claimed=1, state_unknown=1),
        ):
            with self.subTest(result=result.ai):
                self.assertEqual(cli.cli_ai_only_exit_code(result), 1)

    def test_general_ai_only_empty_queue_exits_zero(self) -> None:
        fake = _ai_only_result(status=AI_NO_JOBS, claimed=0, completed=0)
        with patch(
            "run_ingest_architecture.create_ingest_client",
            return_value=SimpleNamespace(),
        ):
            with patch("run_ingest_architecture.SupabaseIngestStore"):
                with patch(
                    "run_ingest_architecture._load_anthropic_ai_helpers",
                    return_value={
                        "summarize_ko": object(),
                        "translate_ja": object(),
                        "enqueue": object(),
                        "revision_precheck": object(),
                    },
                ):
                    with patch(
                        "run_ingest_architecture.run_ai_only",
                        return_value=fake,
                    ):
                        code, stdout, stderr = self._run(AI_ONLY_ARGV, ANTHROPIC_ENV)
        self.assertEqual(code, 0)
        self.assertIn("status=ai_no_jobs", stdout.replace("ingest ai=", "status="))
        self.assertIn("작업 내용 없음", stdout)
        self.assertIn("ai_no_jobs", stdout)
        self.assertIn("ingest exit=0", stdout)
        self.assertEqual(stderr, "")

    def test_targeted_ai_only_empty_queue_still_fails(self) -> None:
        fake = _ai_only_result(status=AI_NO_JOBS, claimed=0, completed=0)
        with patch("run_ingest_architecture.create_ingest_client", return_value=SimpleNamespace()):
            with patch("run_ingest_architecture.SupabaseIngestStore"):
                with patch(
                    "run_ingest_architecture._load_anthropic_ai_helpers",
                    return_value={
                        "summarize_ko": object(),
                        "translate_ja": object(),
                        "enqueue": object(),
                        "revision_precheck": object(),
                    },
                ):
                    with patch("run_ingest_architecture.run_ai_only", return_value=fake):
                        code, stdout, stderr = self._run(
                            AI_ONLY_ARGV + [
                                "--ai-source-item-id", "babb1e07-a8c8-458e-ba07-10979c1726a6",
                                "--ai-revision-hash", "a" * 64,
                            ],
                            ANTHROPIC_ENV,
                        )
        self.assertEqual(code, 1)
        self.assertNotIn("작업 내용 없음", stdout)
        self.assertIn("ai_no_jobs", stdout)
        self.assertIn("ingest exit=1", stdout)
        self.assertEqual(stderr, "")

    def test_ai_only_and_run_ai_are_mutually_exclusive(self) -> None:
        with self.assertRaises(SystemExit) as caught:
            cli.main(
                [
                    "--ai-only",
                    "--run-ai",
                    "--execute",
                    "--ai-limit",
                    "1",
                ]
            )
        self.assertEqual(caught.exception.code, 2)
        with self.assertRaises(SystemExit) as both:
            cli.main(
                [
                    "--source",
                    CANONICAL_POLICY_SOURCE,
                    "--ai-only",
                    "--execute",
                    "--ai-limit",
                    "1",
                ]
            )
        self.assertEqual(both.exception.code, 2)

    def test_cli_has_no_legacy_ai_provider(self) -> None:
        source = inspect.getsource(cli)
        for token in (
            "fetch_and_save",
            "_load_legacy_ai_helpers",
            "PROVIDER_GEMINI",
            "GEMINI_API_KEY",
            "summarize_with_gemini",
            "google-genai",
            "google.genai",
        ):
            self.assertNotIn(token, source)
        loader = inspect.getsource(cli._load_anthropic_ai_helpers)
        self.assertIn("ai_queue_rpc", loader)
        self.assertIn("ClaudeAdapter", loader)

    def test_rejected_provider_does_not_load_anthropic(self) -> None:
        with patch("run_ingest_architecture._load_anthropic_ai_helpers") as helpers:
            with self.assertRaises(cli.ProviderError) as caught:
                cli._load_ai_helpers("gemini", "unused-key")
        self.assertEqual(caught.exception.code, "invalid_ai_provider")
        helpers.assert_not_called()

    def test_run_ai_uses_anthropic_helpers(self) -> None:
        fake_result = _result(ai=AiWorkerResult(status=AI_PROCESSED, claimed=1, completed=1))
        with patch(
            "run_ingest_architecture.create_ingest_client",
            return_value=SimpleNamespace(),
        ):
            with patch(
                "run_ingest_architecture.YouthcenterPolicyConnector",
                return_value=object(),
            ):
                with patch(
                    "run_ingest_architecture._load_anthropic_ai_helpers",
                    return_value={
                        "summarize_ko": object(),
                        "translate_ja": object(),
                        "enqueue": object(),
                        "revision_precheck": object(),
                    },
                ) as helpers:
                    with patch(
                        "run_ingest_architecture.run_ingest_architecture",
                        return_value=fake_result,
                    ) as run:
                        code, stdout, stderr = self._run(
                            [
                                "--source",
                                CANONICAL_POLICY_SOURCE,
                                "--execute",
                                "--run-ai",
                                "--ai-limit",
                                "1",
                            ],
                            AI_ENV,
                        )
        self.assertEqual(code, 0)
        helpers.assert_called_once_with("local-anthropic-key")
        self.assertTrue(run.call_args.kwargs["run_ai"])
        self.assertEqual(run.call_args.kwargs["ai_limit"], 1)
        self.assertIn("ingest source=", stdout)
        self.assertEqual(stderr, "")


if __name__ == "__main__":
    unittest.main()
