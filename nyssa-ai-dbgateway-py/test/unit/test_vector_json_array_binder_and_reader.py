"""Unit tests for vector, JSON, and scalar array parameter binding and record reading."""

import json
import math
import sqlite3
import struct
from uuid import UUID

import pytest
from psycopg.types.json import Jsonb

from nyssa_ai_dbgateway.commands.db_parameter_binder import DbParameterBinder
from nyssa_ai_dbgateway.commands.db_record_reader import DbRecordReader


def _pack_little_endian_floats(values: list[float]) -> bytes:
    return struct.pack(f"<{len(values)}f", *values)


def test_add_vector_and_nullable_vector_postgres_binds_untyped_pgvector_literal() -> None:
    binder = DbParameterBinder()
    binder.add_vector("embedding", [0.125, -0.5, 1.0])
    binder.add_nullable_vector("@secondary", (0.5, -1.25))

    pg_values = binder.to_postgres_values(["embedding", "secondary"])

    assert len(pg_values) == 2
    assert pg_values[0] in ("[0.125,-0.5,1]", "[0.125,-0.5,1.0]")
    assert pg_values[1] == "[0.5,-1.25]"


def test_add_vector_and_nullable_vector_sqlite_binds_little_endian_float32_bytes() -> None:
    binder = DbParameterBinder()
    values = [0.125, -0.5, 1.0]
    binder.add_vector("embedding", values)
    binder.add_nullable_vector("@secondary", [0.25, -2.0])

    sqlite_params = binder.to_sqlite_dict()

    assert sqlite_params["embedding"] == _pack_little_endian_floats(values)
    assert isinstance(sqlite_params["embedding"], bytes)
    assert sqlite_params["secondary"] == _pack_little_endian_floats([0.25, -2.0])
    assert isinstance(sqlite_params["secondary"], bytes)


def test_add_nullable_vector_none_binds_none_across_dialects() -> None:
    binder = DbParameterBinder()
    binder.add_nullable_vector("embedding", None)
    binder.add_nullable_vector("@secondary", None)

    assert binder.to_sqlite_dict() == {"embedding": None, "secondary": None}
    assert binder.to_postgres_values(["embedding", "secondary"]) == [None, None]


@pytest.mark.parametrize(
    "invalid_vector",
    [
        [],
        (),
        [0.1, math.nan, 0.3],
        [math.inf, 1.0],
        [1.0, -math.inf],
        [1e40],
        [-1e40],
    ],
)
def test_add_vector_and_nullable_vector_empty_or_non_finite_raises_value_error(
    invalid_vector: list[float] | tuple[float, ...],
) -> None:
    binder = DbParameterBinder()

    with pytest.raises(ValueError):
        binder.add_vector("vec", invalid_vector)

    with pytest.raises(ValueError):
        binder.add_nullable_vector("vec", invalid_vector)

    assert binder.to_sqlite_dict() == {}
    with pytest.raises(ValueError, match="Missing parameter value"):
        binder.to_postgres_values(["vec"])


@pytest.mark.parametrize("overflow_vector", [[1e40], [-1e40], [0.5, 1e40], [0.5, -1e40]])
def test_vector_float32_overflow_rejected_in_binder_and_reader(overflow_vector: list[float]) -> None:
    binder = DbParameterBinder()

    with pytest.raises(ValueError, match="finite float32"):
        binder.add_vector("vec", overflow_vector)
    with pytest.raises(ValueError, match="finite float32"):
        binder.add_nullable_vector("vec", overflow_vector)

    assert binder.to_sqlite_dict() == {}
    with pytest.raises(ValueError, match="Missing parameter value"):
        binder.to_postgres_values(["vec"])

    pg_literal = "[" + ",".join(str(x) for x in overflow_vector) + "]"
    reader = DbRecordReader(
        [overflow_vector, pg_literal],
        ["list_vec", "pg_vec"],
        dialect="postgres",
    )
    for col in ("list_vec", "pg_vec"):
        with pytest.raises(ValueError, match="finite float32"):
            reader.get_vector(col)
        with pytest.raises(ValueError, match="finite float32"):
            reader.get_nullable_vector(col)


@pytest.mark.parametrize("invalid_name", ["", "   ", "@", "  @  ", ":"])
def test_add_vector_and_nullable_vector_invalid_name_raises_value_error(invalid_name: str) -> None:
    binder = DbParameterBinder()

    with pytest.raises(ValueError):
        binder.add_vector(invalid_name, [1.0])

    with pytest.raises(ValueError):
        binder.add_nullable_vector(invalid_name, [1.0])

    assert binder.to_sqlite_dict() == {}


def test_add_json_valid_json_and_none_binds_for_postgres_and_sqlite() -> None:
    json_object = '{"role":"assistant","score":1}'
    json_array = '[1,"two",true]'
    binder = DbParameterBinder()

    binder.add_json("obj", json_object)
    binder.add_json("@arr", json_array)
    binder.add_json("empty", None)

    sqlite_params = binder.to_sqlite_dict()
    assert sqlite_params["obj"] == json_object
    assert sqlite_params["arr"] == json_array
    assert sqlite_params["empty"] is None

    pg_values = binder.to_postgres_values(["obj", "arr", "empty"])
    assert len(pg_values) == 3
    if isinstance(pg_values[0], Jsonb):
        assert pg_values[0].obj == json.loads(json_object)
    else:
        assert pg_values[0] == json_object

    if isinstance(pg_values[1], Jsonb):
        assert pg_values[1].obj == json.loads(json_array)
    else:
        assert pg_values[1] == json_array

    assert pg_values[2] is None


@pytest.mark.parametrize(
    "invalid_json",
    [
        "",
        "   ",
        "{invalid",
        "[1, 2",
        "undefined",
        "{'single':'quote'}",
        '{"a":1,}',
        "123abc",
        '{"a":1} {"b":2}',
    ],
)
def test_add_json_blank_or_invalid_json_raises_value_error(invalid_json: str) -> None:
    binder = DbParameterBinder()

    with pytest.raises(ValueError):
        binder.add_json("payload", invalid_json)

    assert binder.to_sqlite_dict() == {}


def test_add_json_invalid_parameter_name_raises_value_error() -> None:
    binder = DbParameterBinder()

    for invalid_name in ("", "   ", "@", ":"):
        with pytest.raises(ValueError):
            binder.add_json(invalid_name, '{"ok":true}')

    assert binder.to_sqlite_dict() == {}


def test_add_scalar_arrays_postgres_binds_typed_lists_empty_lists_and_none() -> None:
    guid1 = UUID("11111111-1111-1111-1111-111111111111")
    guid2 = UUID("22222222-2222-2222-2222-222222222222")
    binder = DbParameterBinder()

    binder.add_string_array("tags", ["alpha", "beta"])
    binder.add_guid_array("ids", [guid1, str(guid2)])
    binder.add_int64_array("bigs", [10, 9_000_000_000])
    binder.add_int32_array("ints", [1, -2, 3])
    binder.add_string_array("empty_tags", [])
    binder.add_guid_array("empty_ids", [])
    binder.add_int64_array("empty_bigs", [])
    binder.add_int32_array("empty_ints", [])
    binder.add_string_array("null_tags", None)
    binder.add_guid_array("null_ids", None)
    binder.add_int64_array("null_bigs", None)
    binder.add_int32_array("null_ints", None)

    pg_values = binder.to_postgres_values(
        [
            "tags",
            "ids",
            "bigs",
            "ints",
            "empty_tags",
            "empty_ids",
            "empty_bigs",
            "empty_ints",
            "null_tags",
            "null_ids",
            "null_bigs",
            "null_ints",
        ]
    )

    assert pg_values[0] == ["alpha", "beta"]
    assert pg_values[1] == [guid1, guid2]
    assert pg_values[2] == [10, 9_000_000_000]
    assert pg_values[3] == [1, -2, 3]
    assert pg_values[4] == []
    assert pg_values[5] == []
    assert pg_values[6] == []
    assert pg_values[7] == []
    assert pg_values[8] is None
    assert pg_values[9] is None
    assert pg_values[10] is None
    assert pg_values[11] is None

    with pytest.raises(ValueError):
        binder.add_string_array("", ["a"])
    with pytest.raises(ValueError):
        binder.add_guid_array("@", [guid1])
    with pytest.raises(ValueError):
        binder.add_int64_array(" ", [1])
    with pytest.raises(ValueError):
        binder.add_int32_array("", [1])
    with pytest.raises(ValueError):
        binder.add_guid_array("bad_ids", ["not-a-uuid"])


def test_get_vector_and_nullable_vector_reads_list_pgvector_string_sqlite_bytes_and_none() -> None:
    expected = [0.125, -0.5, 1.0]
    blob = _pack_little_endian_floats(expected)

    conn = sqlite3.connect(":memory:")
    try:
        row = conn.execute("SELECT '[0.125,-0.5,1]', ?, NULL;", (blob,)).fetchone()
    finally:
        conn.close()

    assert row is not None
    sqlite_reader = DbRecordReader(row, ["pgvec", "blob", "empty"], dialect="sqlite")
    assert sqlite_reader.get_vector(0) == expected
    assert isinstance(sqlite_reader.get_vector(0), list)
    assert sqlite_reader.get_vector("pgvec") == expected
    assert sqlite_reader.get_vector(1) == expected
    assert sqlite_reader.get_vector("blob") == expected
    assert sqlite_reader.get_nullable_vector(0) == expected
    assert sqlite_reader.get_nullable_vector(1) == expected
    assert sqlite_reader.get_nullable_vector(2) is None
    assert sqlite_reader.get_nullable_vector("empty") is None
    with pytest.raises(ValueError):
        sqlite_reader.get_vector(2)

    mixed_reader = DbRecordReader(
        [
            expected,
            "[0.125,-0.5,1]",
            blob,
            None,
            b"\x01\x02\x03",
            "invalid",
            "[]",
            [0.1, math.nan, 0.3],
            struct.pack("<f", math.inf),
        ],
        [
            "float_list",
            "pg_str",
            "blob",
            "null_vec",
            "bad_bytes",
            "bad_str",
            "empty_str",
            "nan_list",
            "inf_bytes",
        ],
        dialect="postgres",
    )

    assert mixed_reader.get_vector(0) == expected
    assert mixed_reader.get_vector(1) == expected
    assert mixed_reader.get_vector(2) == expected
    assert mixed_reader.get_nullable_vector(3) is None

    for bad_idx in (3, 4, 5, 6, 7, 8):
        with pytest.raises(ValueError):
            mixed_reader.get_vector(bad_idx)

    for invalid_idx in (4, 5, 6, 7, 8):
        with pytest.raises(ValueError):
            mixed_reader.get_nullable_vector(invalid_idx)


def test_get_scalar_arrays_reads_typed_lists_empty_lists_and_none() -> None:
    guid1 = UUID("11111111-1111-1111-1111-111111111111")
    guid2 = UUID("22222222-2222-2222-2222-222222222222")

    reader = DbRecordReader(
        [
            ["alpha", "beta"],
            [],
            [guid1, guid2],
            [],
            [10, 9_000_000_000],
            [],
            [1, -2, 3],
            [],
            None,
        ],
        [
            "tags",
            "empty_tags",
            "ids",
            "empty_ids",
            "bigs",
            "empty_bigs",
            "ints",
            "empty_ints",
            "null_col",
        ],
        dialect="postgres",
    )

    assert reader.get_string_array(0) == ["alpha", "beta"]
    assert reader.get_string_array("TAGS") == ["alpha", "beta"]
    assert reader.get_nullable_string_array(0) == ["alpha", "beta"]
    assert reader.get_string_array(1) == []

    assert reader.get_guid_array(2) == [guid1, guid2]
    assert reader.get_guid_array("IDS") == [guid1, guid2]
    assert reader.get_nullable_guid_array(2) == [guid1, guid2]
    assert reader.get_guid_array(3) == []

    assert reader.get_int64_array(4) == [10, 9_000_000_000]
    assert reader.get_int64_array("BIGS") == [10, 9_000_000_000]
    assert reader.get_nullable_int64_array(4) == [10, 9_000_000_000]
    assert reader.get_int64_array(5) == []

    assert reader.get_int32_array(6) == [1, -2, 3]
    assert reader.get_int32_array("INTS") == [1, -2, 3]
    assert reader.get_nullable_int32_array(6) == [1, -2, 3]
    assert reader.get_int32_array(7) == []

    assert reader.get_nullable_string_array(8) is None
    assert reader.get_nullable_guid_array(8) is None
    assert reader.get_nullable_int64_array(8) is None
    assert reader.get_nullable_int32_array(8) is None

    with pytest.raises(ValueError):
        reader.get_string_array(8)
    with pytest.raises(ValueError):
        reader.get_guid_array(8)
    with pytest.raises(ValueError):
        reader.get_int64_array(8)
    with pytest.raises(ValueError):
        reader.get_int32_array(8)
