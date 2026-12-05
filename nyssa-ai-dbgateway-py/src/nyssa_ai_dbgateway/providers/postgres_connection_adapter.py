# Responsibility: PostgreSQL connection adapter using psycopg.
# Public interface:
# `-- PostgresConnectionAdapter
#     +-- begin_transaction()
#     +-- close()
#     +-- commit()
#     +-- execute_non_query(sql, params, timeout_seconds)
#     +-- execute_query(sql, params, timeout_seconds)
#     +-- execute_scalar(sql, params, timeout_seconds)
#     +-- new(connection)
#     `-- rollback()
"""PostgreSQL connection adapter."""

from collections.abc import Mapping, Sequence
from contextlib import suppress

import psycopg

from nyssa_ai_dbgateway.commands.db_parameter_binder import DbParameterBinder


def _append_escaped_percent(out: list[str], chunk: str) -> None:
    out.append(chunk.replace("%", "%%"))


def _match_dollar_tag(sql: str, start: int) -> str | None:
    length = len(sql)
    idx = start + 1
    if idx < length and sql[idx] == "$":
        return "$$"
    if idx < length and (sql[idx].isalpha() or sql[idx] == "_"):
        idx += 1
        while idx < length and (sql[idx].isalnum() or sql[idx] == "_"):
            idx += 1
        if idx < length and sql[idx] == "$":
            return sql[start : idx + 1]
    return None


def _rewrite_dollar_placeholders(
    sql: str,
    params: Sequence[object],
) -> tuple[str, list[object] | None]:
    out: list[str] = []
    bound: list[object] = []
    saw_dollar = False
    i = 0
    length = len(sql)

    while i < length:
        ch = sql[i]

        if ch == "'":
            start = i
            i += 1
            while i < length:
                if sql[i] == "'":
                    if i + 1 < length and sql[i + 1] == "'":
                        i += 2
                    else:
                        i += 1
                        break
                else:
                    i += 1
            _append_escaped_percent(out, sql[start:i])
            continue

        if ch == '"':
            start = i
            i += 1
            while i < length:
                if sql[i] == '"':
                    if i + 1 < length and sql[i + 1] == '"':
                        i += 2
                    else:
                        i += 1
                        break
                else:
                    i += 1
            _append_escaped_percent(out, sql[start:i])
            continue

        if ch == "-" and i + 1 < length and sql[i + 1] == "-":
            end = sql.find("\n", i + 2)
            stop = length if end == -1 else end + 1
            _append_escaped_percent(out, sql[i:stop])
            i = stop
            continue

        if ch == "/" and i + 1 < length and sql[i + 1] == "*":
            end = sql.find("*/", i + 2)
            stop = length if end == -1 else end + 2
            _append_escaped_percent(out, sql[i:stop])
            i = stop
            continue

        if ch == "$":
            preceded_by_ident = i > 0 and (sql[i - 1].isalnum() or sql[i - 1] == "_")
            if not preceded_by_ident:
                tag = _match_dollar_tag(sql, i)
                if tag is not None:
                    close = sql.find(tag, i + len(tag))
                    if close != -1:
                        stop = close + len(tag)
                        _append_escaped_percent(out, sql[i:stop])
                        i = stop
                        continue
                if i + 1 < length and sql[i + 1].isdigit():
                    j = i + 1
                    while j < length and sql[j].isdigit():
                        j += 1
                    if j == length or not (sql[j].isalpha() or sql[j] == "_"):
                        param_idx = int(sql[i + 1 : j])
                        if param_idx < 1 or param_idx > len(params):
                            raise ValueError(
                                f"Placeholder ${param_idx} is out of range for {len(params)} parameter(s)."
                            )
                        saw_dollar = True
                        out.append("%s")
                        bound.append(params[param_idx - 1])
                        i = j
                        continue

        out.append("%%" if ch == "%" else ch)
        i += 1

    if saw_dollar:
        return "".join(out), bound
    if not params:
        return sql, None
    return sql, list(params)


def _prepare_sql_and_params(
    sql: str,
    params: Sequence[object] | Mapping[str, object] | None,
) -> tuple[str, Sequence[object] | Mapping[str, object] | None]:
    if params is None:
        return sql, None
    if isinstance(params, Mapping):
        return (sql, params) if params else (sql, None)
    if isinstance(params, (str, bytes, bytearray)):
        raise TypeError("params must be a sequence or mapping of parameter values.")
    return _rewrite_dollar_placeholders(sql, params)


class PostgresConnectionAdapter:
    """Adapter wrapping psycopg.Connection."""

    def __init__(self, connection: object) -> None:
        if not isinstance(connection, psycopg.Connection):
            raise TypeError("connection must be a psycopg.Connection")
        self._conn = connection
        self._in_transaction = (
            connection.info.transaction_status != psycopg.pq.TransactionStatus.IDLE
        )
        if not self._in_transaction and not connection.autocommit:
            connection.autocommit = True
        DbParameterBinder.register_postgres_adapters(connection.adapters)

    def execute_non_query(
        self,
        sql: str,
        params: Sequence[object] | Mapping[str, object] | None = None,
        timeout_seconds: int = 30,
    ) -> int:
        prepared_sql, prepared_params = _prepare_sql_and_params(sql, params)
        with self._conn.cursor() as cursor:
            cursor.execute(prepared_sql, prepared_params)
            return int(cursor.rowcount)

    def execute_scalar(
        self,
        sql: str,
        params: Sequence[object] | Mapping[str, object] | None = None,
        timeout_seconds: int = 30,
    ) -> object:
        prepared_sql, prepared_params = _prepare_sql_and_params(sql, params)
        with self._conn.cursor() as cursor:
            cursor.execute(prepared_sql, prepared_params)
            row = cursor.fetchone()
            return row[0] if row is not None else None

    def execute_query(
        self,
        sql: str,
        params: Sequence[object] | Mapping[str, object] | None = None,
        timeout_seconds: int = 30,
    ) -> tuple[list[str], list[tuple[object, ...]]]:
        prepared_sql, prepared_params = _prepare_sql_and_params(sql, params)
        with self._conn.cursor() as cursor:
            cursor.execute(prepared_sql, prepared_params)
            columns = [desc[0] for desc in cursor.description] if cursor.description else []
            rows = cursor.fetchall()
            return columns, rows

    def begin_transaction(self) -> None:
        if not self._in_transaction:
            if self._conn.autocommit:
                self._conn.execute("BEGIN;")
            self._in_transaction = True

    def commit(self) -> None:
        if self._in_transaction:
            if self._conn.autocommit:
                self._conn.execute("COMMIT;")
            else:
                self._conn.commit()
            self._in_transaction = False

    def rollback(self) -> None:
        if self._in_transaction:
            if self._conn.autocommit:
                self._conn.execute("ROLLBACK;")
            else:
                self._conn.rollback()
            self._in_transaction = False

    def close(self) -> None:
        if self._in_transaction:
            with suppress(psycopg.Error):
                self.rollback()
        self._conn.close()
