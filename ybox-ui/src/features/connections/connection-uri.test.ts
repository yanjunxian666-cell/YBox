import { describe, expect, it } from "vitest";
import { parseConnectionUri } from "./connection-uri";

describe("parseConnectionUri", () => {
  it("parses MariaDB as its own engine with MySQL defaults", () => {
    const parsed = parseConnectionUri("mariadb://root:secret@db.example.com/shop");
    expect(parsed).toMatchObject({
      database_type: "mariadb",
      host: "db.example.com",
      port: 3306,
      username: "root",
      password: "secret",
      database: "shop",
      ssl_mode: "prefer",
    });
  });

  it("parses SQL Server and mssql aliases with default port and user", () => {
    const parsed = parseConnectionUri("sqlserver://sa:secret@sql.example.com/erp");
    expect(parsed).toMatchObject({
      database_type: "sqlserver",
      host: "sql.example.com",
      port: 1433,
      username: "sa",
      database: "erp",
    });
    expect(parseConnectionUri("mssql://sa:secret@sql.example.com:1444").database_type).toBe("sqlserver");
  });

  it("parses Oracle service names", () => {
    const parsed = parseConnectionUri("oracle://system:secret@ora.example.com:1521/FREEPDB1");
    expect(parsed).toMatchObject({
      database_type: "oracle",
      host: "ora.example.com",
      port: 1521,
      username: "system",
      password: "secret",
      database: "FREEPDB1",
    });
  });

  it("parses MongoDB URIs with TLS and timeout options", () => {
    const parsed = parseConnectionUri(
      "mongodb://app:secret@mongo.example.com/appdb?tls=true&serverSelectionTimeoutMS=8000",
    );
    expect(parsed).toMatchObject({
      database_type: "mongodb",
      host: "mongo.example.com",
      port: 27017,
      username: "app",
      password: "secret",
      database: "appdb",
      ssl_mode: "require",
      connect_timeout_secs: 8,
    });
    expect(parseConnectionUri("mongo://mongo.example.com").database_type).toBe("mongodb");
  });

  it("keeps SQLite file URIs working and rejects unknown schemes", () => {
    const sqlite = parseConnectionUri("sqlite:///C:/data/sample.db?mode=ro");
    expect(sqlite.database_type).toBe("sqlite");
    expect(sqlite.database).toBe("C:/data/sample.db");
    expect(sqlite.readonly).toBe(true);
    expect(() => parseConnectionUri("ftp://example.com/app")).toThrow(/暂不支持/);
  });
});
