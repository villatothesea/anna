import type { CliAccountDTO, CliDriverId } from "@anna/shared";
import type { AnnaSqlite } from "../sqlite.ts";
import { uuidv7 } from "../../utils/id.ts";

interface CliAccountRow {
  id: string;
  cli_driver: CliDriverId;
  label: string;
  account_email: string | null;
  plan_label: string | null;
  is_active: number;
  last_login_at: number | null;
  created_at: number;
}

export class CliAccountRepo {
  private readonly sqlite: AnnaSqlite;

  constructor(sqlite: AnnaSqlite) {
    this.sqlite = sqlite;
  }

  private map(row: CliAccountRow): CliAccountDTO {
    return {
      id: row.id,
      cliDriver: row.cli_driver,
      label: row.label,
      accountEmail: row.account_email,
      planLabel: row.plan_label,
      isActive: row.is_active === 1,
      lastLoginAt: row.last_login_at,
      createdAt: row.created_at,
    };
  }

  public listByDriver(driver: CliDriverId): CliAccountDTO[] {
    const rows = this.sqlite.db
      .query("SELECT * FROM cli_accounts WHERE cli_driver = ? ORDER BY is_active DESC, created_at ASC")
      .all(driver) as CliAccountRow[];
    return rows.map((r) => this.map(r));
  }

  public getById(id: string): CliAccountDTO | null {
    const row = this.sqlite.db
      .query("SELECT * FROM cli_accounts WHERE id = ?")
      .get(id) as CliAccountRow | null;
    return row ? this.map(row) : null;
  }

  public getActive(driver: CliDriverId): CliAccountDTO | null {
    const row = this.sqlite.db
      .query("SELECT * FROM cli_accounts WHERE cli_driver = ? AND is_active = 1 LIMIT 1")
      .get(driver) as CliAccountRow | null;
    return row ? this.map(row) : null;
  }

  public remove(id: string): boolean {
    const res = this.sqlite.db.query("DELETE FROM cli_accounts WHERE id = ?").run(id);
    return res.changes > 0;
  }

  public deactivateAll(driver: CliDriverId): boolean {
    const res = this.sqlite.db
      .query("UPDATE cli_accounts SET is_active = 0 WHERE cli_driver = ? AND is_active = 1")
      .run(driver);
    return res.changes > 0;
  }

  /**
   * Atomically guarantees single-active mutual exclusion per CLI driver.
   */
  public upsertAndActivate(input: {
    id?: string;
    driver: CliDriverId;
    label: string;
    accountEmail?: string | null;
    planLabel?: string | null;
  }): CliAccountDTO {
    const now = Date.now();
    return this.sqlite.transaction(() => {
      this.deactivateAll(input.driver);

      let existing = input.id ? this.getById(input.id) : null;
      if (!existing && input.accountEmail) {
        const row = this.sqlite.db
          .query(
            "SELECT * FROM cli_accounts WHERE cli_driver = ? AND LOWER(account_email) = LOWER(?) LIMIT 1",
          )
          .get(input.driver, input.accountEmail) as CliAccountRow | null;
        existing = row ? this.map(row) : null;
      }

      if (existing) {
        this.sqlite.db
          .query(
            `UPDATE cli_accounts SET label = ?, account_email = ?, plan_label = ?, is_active = 1, last_login_at = ?
             WHERE id = ?`,
          )
          .run(
            input.label || existing.label,
            input.accountEmail !== undefined ? input.accountEmail : existing.accountEmail,
            input.planLabel !== undefined ? input.planLabel : existing.planLabel,
            now,
            existing.id,
          );
        return this.getById(existing.id)!;
      }

      const id = input.id ?? uuidv7("acct");
      this.sqlite.db
        .query(
          `INSERT INTO cli_accounts (id, cli_driver, label, account_email, plan_label, is_active, last_login_at, created_at)
           VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          id,
          input.driver,
          input.label,
          input.accountEmail ?? null,
          input.planLabel ?? null,
          now,
          now,
        );
      return this.getById(id)!;
    });
  }

  public registerInactive(input: {
    id?: string;
    driver: CliDriverId;
    label: string;
    accountEmail?: string | null;
    planLabel?: string | null;
  }): CliAccountDTO {
    const id = input.id ?? uuidv7("acct");
    const now = Date.now();
    this.sqlite.db
      .query(
        `INSERT INTO cli_accounts (id, cli_driver, label, account_email, plan_label, is_active, created_at)
         VALUES (?, ?, ?, ?, ?, 0, ?)`,
      )
      .run(id, input.driver, input.label, input.accountEmail ?? null, input.planLabel ?? null, now);
    return this.getById(id)!;
  }
}
