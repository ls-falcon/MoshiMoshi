/**
 * In-memory stand-in for `PrismaService` used by the registration e2e suite.
 *
 * The suite drives the real HTTP stack (`AppModule`, the global `ValidationPipe`,
 * the controller, and every service) and mocks only the two external boundaries:
 * PostgreSQL and the Telnyx Verify API. Keeping persistence in memory makes the
 * suite hermetic and deterministic — it needs no database, so
 * `pnpm --filter @moshimoshi/api test:e2e` is green on a clean checkout and in
 * CI. The trade-off is that it cannot prove the schema's unique indexes; that is
 * what the Prisma migration and the service unit tests own.
 *
 * The query surface mirrors only what `RegistrationService` and `AuthService`
 * actually call, and it deliberately enforces the `email` /
 * `destination_personal_number` uniqueness so the RF-5 race branch is exercised.
 */

export interface UserRow {
  user_id: number;
  email: string;
  destination_personal_number: string;
  password_hash: string;
  telnyx_number: string | null;
  is_active: boolean;
  is_verified: boolean;
  failed_sign_in_attempts: number;
  locked_until: Date | null;
  created_at: Date;
}

export interface RefreshTokenRow {
  token_id: number;
  user_id: number;
  token_hash: string;
  expires_at: Date;
  revoked_at: Date | null;
  created_at: Date;
}

export interface DeliveryLogRow {
  log_id: number;
  user_id: number;
  telnyx_verification_id: string | null;
  channel: string;
  status: string;
  sent_at: Date;
}

export interface VirtualNumberRow {
  number_id: number;
  phone_number: string;
  is_assigned: boolean;
  assigned_at: Date | null;
}

const HOUR_MS = 60 * 60 * 1000;

/** Supports the boolean, scalar, and Date-comparison predicates the services use. */
function matchesWhere(row: object, where: Record<string, unknown>): boolean {
  const record = row as Record<string, unknown>;
  return Object.entries(where).every(([key, condition]) => {
    if (key === 'OR') {
      return (condition as Array<Record<string, unknown>>).some((clause) =>
        matchesWhere(record, clause),
      );
    }
    if (condition instanceof Date) {
      const actual = record[key];
      return actual instanceof Date && actual.getTime() === condition.getTime();
    }
    if (condition !== null && typeof condition === 'object') {
      const actual = record[key];
      return Object.entries(condition as Record<string, Date>).every(([operator, threshold]) => {
        if (!(actual instanceof Date)) return false;
        if (operator === 'gte') return actual >= threshold;
        if (operator === 'gt') return actual > threshold;
        if (operator === 'lte') return actual <= threshold;
        if (operator === 'lt') return actual < threshold;
        throw new Error(`unsupported operator ${operator}`);
      });
    }
    return record[key] === condition;
  });
}

export class InMemoryPrisma {
  users: UserRow[] = [];
  logs: DeliveryLogRow[] = [];
  pool: VirtualNumberRow[] = [];
  refreshTokens: RefreshTokenRow[] = [];

  private nextUserId = 1;
  private nextLogId = 1;
  private nextPoolId = 1;
  private nextRefreshTokenId = 1;

  seedUser(overrides: Partial<UserRow> = {}): UserRow {
    const user: UserRow = {
      user_id: this.nextUserId++,
      email: `user${this.nextUserId}@example.com`,
      destination_personal_number: '+51999999999',
      password_hash: '$argon2id$v=19$test$hash',
      telnyx_number: null,
      is_active: true,
      is_verified: false,
      failed_sign_in_attempts: 0,
      locked_until: null,
      created_at: new Date(),
      ...overrides,
    };
    this.users.push(user);
    return user;
  }

  seedRefreshToken(overrides: Partial<RefreshTokenRow> = {}): RefreshTokenRow {
    const row: RefreshTokenRow = {
      token_id: this.nextRefreshTokenId++,
      user_id: 1,
      token_hash: `hash-${this.nextRefreshTokenId}`,
      expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      revoked_at: null,
      created_at: new Date(),
      ...overrides,
    };
    this.refreshTokens.push(row);
    return row;
  }

  seedLog(userId: number, status = 'pending', minutesAgo = 0): DeliveryLogRow {
    const row: DeliveryLogRow = {
      log_id: this.nextLogId++,
      user_id: userId,
      telnyx_verification_id: 'vrf_seed',
      channel: 'SMS',
      status,
      sent_at: new Date(Date.now() - minutesAgo * 60_000),
    };
    this.logs.push(row);
    return row;
  }

  addPoolNumber(phoneNumber: string): VirtualNumberRow {
    const row: VirtualNumberRow = {
      number_id: this.nextPoolId++,
      phone_number: phoneNumber,
      is_assigned: false,
      assigned_at: null,
    };
    this.pool.push(row);
    return row;
  }

  /** Ages an account without touching the wall clock (RF-15). */
  ageUser(user: UserRow, hoursAgo: number): UserRow {
    user.created_at = new Date(Date.now() - hoursAgo * HOUR_MS);
    return user;
  }

  user = {
    findFirst: async (args: { where: Record<string, unknown> }): Promise<UserRow | null> =>
      this.users.find((user) => matchesWhere(user, args.where)) ?? null,

    create: async (args: { data: Record<string, unknown> }): Promise<UserRow> => {
      const email = args.data.email as string;
      const destination = args.data.destination_personal_number as string;
      const clashes =
        this.users.some((user) => user.email === email) ||
        this.users.some((user) => user.destination_personal_number === destination);

      if (clashes) {
        // Mirrors the P2002 the unique indexes raise. `register` must answer this
        // with the generic acknowledgement (RF-5), never a 500.
        throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
      }

      const created = this.seedUser(args.data as Partial<UserRow>);
      return created;
    },

    delete: async (args: { where: { user_id: number } }): Promise<UserRow> => {
      const index = this.users.findIndex((user) => user.user_id === args.where.user_id);
      if (index === -1) throw new Error('user not found');
      const [removed] = this.users.splice(index, 1);
      this.logs = this.logs.filter((log) => log.user_id !== removed.user_id);
      return removed;
    },

    update: async (args: {
      where: { user_id: number };
      data: Record<string, unknown>;
    }): Promise<UserRow> => {
      const user = this.users.find((candidate) => candidate.user_id === args.where.user_id);
      if (!user) throw new Error('user not found');
      Object.assign(user, args.data);
      return user;
    },
  };

  refreshToken = {
    create: async (args: { data: Record<string, unknown> }): Promise<RefreshTokenRow> => {
      const row: RefreshTokenRow = {
        token_id: this.nextRefreshTokenId++,
        user_id: args.data.user_id as number,
        token_hash: args.data.token_hash as string,
        expires_at: args.data.expires_at as Date,
        revoked_at: (args.data.revoked_at as Date | null) ?? null,
        created_at: (args.data.created_at as Date) ?? new Date(),
      };
      this.refreshTokens.push(row);
      return row;
    },

    findFirst: async (args: {
      where: Record<string, unknown>;
    }): Promise<RefreshTokenRow | null> =>
      this.refreshTokens.find((row) => matchesWhere(row, args.where)) ?? null,

    update: async (args: {
      where: { token_id: number };
      data: Record<string, unknown>;
    }): Promise<RefreshTokenRow> => {
      const row = this.refreshTokens.find((candidate) => candidate.token_id === args.where.token_id);
      if (!row) throw new Error('refresh token not found');
      Object.assign(row, args.data);
      return row;
    },

    updateMany: async (args: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }): Promise<{ count: number }> => {
      const matched = this.refreshTokens.filter((row) => matchesWhere(row, args.where));
      this.refreshTokens = this.refreshTokens.map((row) =>
        matchesWhere(row, args.where) ? { ...row, ...args.data } : row,
      );
      return { count: matched.length };
    },
  };

  verificationDeliveryLog = {
    create: async (args: { data: Record<string, unknown> }): Promise<DeliveryLogRow> => {
      const row: DeliveryLogRow = {
        log_id: this.nextLogId++,
        user_id: args.data.user_id as number,
        telnyx_verification_id: (args.data.telnyx_verification_id as string | null) ?? null,
        channel: (args.data.channel as string) ?? 'SMS',
        status: (args.data.status as string) ?? 'pending',
        sent_at: new Date(),
      };
      this.logs.push(row);
      return row;
    },

    count: async (args: { where: Record<string, unknown> }): Promise<number> =>
      this.logs.filter((log) => matchesWhere(log, args.where)).length,

    updateMany: async (args: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }): Promise<{ count: number }> => {
      const matched = this.logs.filter((log) => matchesWhere(log, args.where));
      this.logs = this.logs.map((log) =>
        matchesWhere(log, args.where) ? { ...log, ...args.data } : log,
      );
      return { count: matched.length };
    },
  };

  virtualNumberPool = {
    findFirst: async (): Promise<VirtualNumberRow | null> =>
      this.pool.find((entry) => !entry.is_assigned) ?? null,

    updateMany: async (args: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }): Promise<{ count: number }> => {
      const target = this.pool.find((entry) => entry.number_id === args.where.number_id);
      if (!target) return { count: 0 };
      if (args.where.is_assigned !== undefined && target.is_assigned !== args.where.is_assigned) {
        return { count: 0 };
      }
      Object.assign(target, args.data);
      return { count: 1 };
    },
  };

  $transaction = async (arg: unknown): Promise<unknown> => {
    if (typeof arg === 'function') {
      return (arg as (tx: InMemoryPrisma) => Promise<unknown>)(this);
    }
    return Promise.all(arg as Array<Promise<unknown>>);
  };
}
