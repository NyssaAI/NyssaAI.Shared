using System.Collections;
using System.Data.Common;

namespace NyssaAI.DbGateway.Tests.Commands;

internal sealed class StubDbDataReader(params object[] values) : DbDataReader
{
    private readonly object[] _values = values;
    private bool _read;

    public override int FieldCount => _values.Length;
    public override int RecordsAffected => 0;
    public override bool HasRows => true;
    public override bool IsClosed => false;
    public override int Depth => 0;
    public override object this[int ordinal] => _values[ordinal];
    public override object this[string name] => throw new NotSupportedException();
    public override bool GetBoolean(int ordinal) => (bool)_values[ordinal];
    public override byte GetByte(int ordinal) => (byte)_values[ordinal];
    public override long GetBytes(int ordinal, long dataOffset, byte[]? buffer, int bufferOffset, int length) => throw new NotSupportedException();
    public override char GetChar(int ordinal) => (char)_values[ordinal];
    public override long GetChars(int ordinal, long dataOffset, char[]? buffer, int bufferOffset, int length) => throw new NotSupportedException();
    public override string GetDataTypeName(int ordinal) => _values[ordinal].GetType().Name;
    public override DateTime GetDateTime(int ordinal) => (DateTime)_values[ordinal];
    public override decimal GetDecimal(int ordinal) => (decimal)_values[ordinal];
    public override double GetDouble(int ordinal) => (double)_values[ordinal];
    public override Type GetFieldType(int ordinal) => _values[ordinal].GetType();
    public override float GetFloat(int ordinal) => (float)_values[ordinal];
    public override Guid GetGuid(int ordinal) => (Guid)_values[ordinal];
    public override short GetInt16(int ordinal) => (short)_values[ordinal];
    public override int GetInt32(int ordinal) => (int)_values[ordinal];
    public override long GetInt64(int ordinal) => (long)_values[ordinal];
    public override string GetName(int ordinal) => $"col{ordinal}";
    public override int GetOrdinal(string name) => throw new NotSupportedException();
    public override string GetString(int ordinal) => (string)_values[ordinal];
    public override object GetValue(int ordinal) => _values[ordinal];
    public override int GetValues(object[] values) => throw new NotSupportedException();
    public override bool IsDBNull(int ordinal) => _values[ordinal] is null or DBNull;
    public override bool NextResult() => false;
    public override bool Read() => !_read && (_read = true);
    public override IEnumerator GetEnumerator() => throw new NotSupportedException();
}
