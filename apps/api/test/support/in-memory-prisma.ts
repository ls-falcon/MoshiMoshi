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
  /** Spec 011: captured at registration, editable via PATCH /users/me. */
  first_name: string;
  last_name: string;
  destination_personal_number: string;
  password_hash: string;
  telnyx_number: string | null;
  is_active: boolean;
  is_verified: boolean;
  failed_sign_in_attempts: number;
  locked_until: Date | null;
  created_at: Date;
  /** Spec 009 RF-16: the device FCM token; null when the device never registered. */
  fcm_token: string | null;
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
  /** Spec 004 RF-2: the owning user, unique across the pool. */
  assigned_to_user_id: number | null;

  // --- Spec 007 BlockedPrefix columns, sharing this table ---
  /** BlockedPrefix primary key. Same value as number_id in this double. */
  prefix_id: number;
  /** ISO 3166-1 alpha-2 the prefix is scoped to. */
  country_code: string;
  /** Owner of the rule; null on a bare Spec 001 inventory row. */
  user_id: number | null;
  /** Digits after the country calling code. */
  prefix: string;
  /** Seeded by the platform rather than the user. */
  is_default: boolean;
  /** Distinct from is_assigned: an unassigned pool row is still an active rule. */
  is_active: boolean;
  created_at: Date;
}

export interface CallRow {
  call_id: number;
  user_id: number;
  telnyx_call_control_id: string;
  origin_number: string;
  started_at: Date;
  ended_at: Date | null;
  duration_seconds: number;
  final_status: string;
  calculated_risk_level: number;
  /** Spec 006 RF-4: null means the call was never acoustically scored. */
  robocall_confidence: number | null;
  /** Spec 007 RF-11: which prefix rule rejected the call, when one did. */
  blocked_prefix_id: number | null;
  /** Spec 016: persisted caller identity for the history view. */
  carrier_name: string | null;
  line_type: string | null;
  risk_score: number;
  risk_level: string | null;
}

export interface ListMembershipRow {
  membership_id: number;
  user_id: number;
  list_type: 'ALLOW' | 'BLOCK';
  number_hash: string;
  created_at: Date;
}

export interface PhoneNumberRow {
  phone_number_id: number;
  phone_number: string;
  category: string;
  total_reports: number;
  risk_score: number;
  carrier: string | null;
  line_type: string | null;
  last_reported_at: Date | null;
}

export interface VoicemailRow {
  voicemail_id: number;
  call_id: number;
  transcript_text: string;
  duration_seconds: number;
  download_status: string;
  recorded_at: Date;
}

export interface FilteringConfigRow {
  config_id: number;
  user_id: number;
  profile_status: string;
  silence_filter_active: boolean;
  temp_exception_active: boolean;
  exception_expires_at: Date | null;
  exception_started_at: Date | null;
  exception_mode: string | null;
  profile_status_before: string | null;
  silence_filter_before: boolean | null;
  updated_at: Date;
}

export interface ScreeningRow {
  screening_id: number;
  call_id: number;
  tts_user_response: string;
  full_transcript: string;
  name_match: string | null;
  created_at: Date;
}

export interface TelephonyTokenLogRow {
  token_log_id: number;
  user_id: number;
  token_identifier: string;
  issued_at: Date;
  expires_at: Date;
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
      if ('in' in condition) {
        return (condition as { in: unknown[] }).in.includes(actual);
      }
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
  calls: CallRow[] = [];
  refreshTokens: RefreshTokenRow[] = [];
  telephonyTokenLogs: TelephonyTokenLogRow[] = [];
  listMemberships: ListMembershipRow[] = [];
  phoneNumbers: PhoneNumberRow[] = [];
  voicemails: VoicemailRow[] = [];
  screenings: ScreeningRow[] = [];
  filteringConfigs: FilteringConfigRow[] = [];

  private nextUserId = 1;
  private nextLogId = 1;
  private nextPoolId = 1;
  private nextCallId = 1;
  private nextRefreshTokenId = 1;
  private nextTelephonyTokenLogId = 1;
  private nextMembershipId = 1;
  private nextPhoneNumberId = 1;
  private nextVoicemailId = 1;
  private nextScreeningId = 1;

  seedUser(overrides: Partial<UserRow> = {}): UserRow {
    const user: UserRow = {
      user_id: this.nextUserId++,
      email: `user${this.nextUserId}@example.com`,
      first_name: 'Ana',
      last_name: 'Quispe',
      destination_personal_number: '+51999999999',
      password_hash: '$argon2id$v=19$test$hash',
      telnyx_number: null,
      is_active: true,
      is_verified: false,
      failed_sign_in_attempts: 0,
      locked_until: null,
      created_at: new Date(),
      fcm_token: null,
      ...overrides,
    };
    this.users.push(user);
    return user;
  }

  /** Spec 020: the filtering row, defaulted to the "nothing override" posture. */
  seedFilteringConfig(overrides: Partial<FilteringConfigRow> = {}): FilteringConfigRow {
    const row: FilteringConfigRow = {
      config_id: this.filteringConfigs.length + 1,
      user_id: 1,
      profile_status: 'AVAILABLE',
      silence_filter_active: false,
      temp_exception_active: false,
      exception_expires_at: null,
      exception_started_at: null,
      exception_mode: null,
      profile_status_before: null,
      silence_filter_before: null,
      updated_at: new Date(),
      ...overrides,
    };
    this.filteringConfigs.push(row);
    return row;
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
    const nextId = this.nextPoolId++;
    const row: VirtualNumberRow = {
      number_id: nextId,
      prefix_id: nextId,
      phone_number: phoneNumber,
      is_assigned: false,
      assigned_at: null,
      assigned_to_user_id: null,
      country_code: '',
      user_id: null,
      prefix: phoneNumber,
      is_default: false,
      is_active: false,
      created_at: new Date(),
    };
    this.pool.push(row);
    return row;
  }

  seedCall(overrides: Partial<CallRow> = {}): CallRow {
    const row: CallRow = {
      call_id: this.nextCallId++,
      user_id: 1,
      telnyx_call_control_id: `v3:seed-${this.nextCallId}`,
      origin_number: '+51999999999',
      started_at: new Date(),
      ended_at: null,
      duration_seconds: 0,
      final_status: 'RINGING',
      calculated_risk_level: 0,
      robocall_confidence: null,
      blocked_prefix_id: null,
      carrier_name: null,
      line_type: null,
      risk_score: 0,
      risk_level: null,
      ...overrides,
    };
    this.calls.push(row);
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

    findUnique: async (args: {
      where: { user_id?: number; email?: string };
    }): Promise<UserRow | null> =>
      this.users.find(
        (user) =>
          (args.where.user_id === undefined || user.user_id === args.where.user_id) &&
          (args.where.email === undefined || user.email === args.where.email),
      ) ?? null,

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
      this.telephonyTokenLogs = this.telephonyTokenLogs.filter(
        (log) => log.user_id !== removed.user_id,
      );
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

    updateMany: async (args: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }): Promise<{ count: number }> => {
      const matched = this.users.filter((user) => matchesWhere(user, args.where));
      for (const user of matched) {
        Object.assign(user, args.data);
      }
      return { count: matched.length };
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
    findFirst: async (args?: {
      where?: Record<string, unknown>;
    }): Promise<VirtualNumberRow | null> => {
      if (!args?.where) {
        return this.pool.find((entry) => !entry.is_assigned) ?? null;
      }
      return this.pool.find((entry) => matchesWhere(entry, args.where as Record<string, unknown>)) ?? null;
    },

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

  /**
   * Spec 007 BlockedPrefix, served from the same pool array.
   *
   * Supports the exact query shapes `BlockedPrefixService` issues: an active
   * lookup by owner, and `prefix_id: { in: [...] }` for deactivating the rows a
   * broader prefix subsumes.
   */
  blockedPrefix = {
    findMany: jest.fn(async (args: { where: Record<string, unknown> }) =>
      this.pool.filter((row) =>
        Object.entries(args.where).every(([key, value]) =>
          key === 'user_id' ? row.user_id === value : row.is_active === value,
        ),
      ),
    ),
    create: jest.fn(async (args: { data: Record<string, unknown> }) => {
      const row = this.addPoolNumber(String(args.data.prefix));
      row.user_id = Number(args.data.user_id);
      row.country_code = String(args.data.country_code);
      row.prefix = String(args.data.prefix);
      row.is_active = true;
      row.is_default = (args.data.is_default as boolean) ?? false;
      row.created_at = new Date();
      return row;
    }),
    updateMany: jest.fn(
      async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        const matches = (row: VirtualNumberRow): boolean =>
          Object.entries(args.where).every(([key, value]) => {
            if (key === 'prefix_id') {
              if (Array.isArray(value)) {
                return value.includes(row.prefix_id);
              }
              if (value !== null && typeof value === 'object') {
                const list = (value as { in?: unknown[] }).in;
                return Array.isArray(list) && list.includes(row.prefix_id);
              }
              return row.prefix_id === value;
            }
            if (key === 'user_id') {
              return row.user_id === value;
            }
            return row.is_active === value;
          });

        const matched = this.pool.filter(matches);
        for (const row of matched) {
          row.is_active = false;
        }
        return { count: matched.length };
      },
    ),
  };

  call = {
    findUnique: async (args: {
      where: { telnyx_call_control_id?: string; call_id?: number };
    }): Promise<CallRow | null> => {
      if (args.where.telnyx_call_control_id !== undefined) {
        return (
          this.calls.find(
            (call) => call.telnyx_call_control_id === args.where.telnyx_call_control_id,
          ) ?? null
        );
      }
      if (args.where.call_id !== undefined) {
        return this.calls.find((call) => call.call_id === args.where.call_id) ?? null;
      }
      return null;
    },

    findFirst: async (args: {
      where: Record<string, unknown>;
    }): Promise<CallRow | null> =>
      this.calls.find((call) => matchesWhere(call, args.where)) ?? null,

    findMany: async (args: {
      where: Record<string, unknown>;
      orderBy?: { started_at?: 'asc' | 'desc' };
    }): Promise<CallRow[]> => {
      const matched = this.calls.filter((call) => matchesWhere(call, args.where));
      if (args.orderBy?.started_at) {
        const direction = args.orderBy.started_at === 'desc' ? -1 : 1;
        matched.sort(
          (a, b) => direction * (a.started_at.getTime() - b.started_at.getTime()),
        );
      }
      return matched;
    },

    create: async (args: { data: Record<string, unknown> }): Promise<CallRow> => {
      const controlId = args.data.telnyx_call_control_id as string;
      if (this.calls.some((call) => call.telnyx_call_control_id === controlId)) {
        // Mirrors the unique index the migration creates (RF-7).
        throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
      }
      const row: CallRow = {
        call_id: this.nextCallId++,
        user_id: args.data.user_id as number,
        telnyx_call_control_id: controlId,
        origin_number: args.data.origin_number as string,
        started_at: (args.data.started_at as Date) ?? new Date(),
        ended_at: (args.data.ended_at as Date | null) ?? null,
        duration_seconds: (args.data.duration_seconds as number) ?? 0,
        final_status: args.data.final_status as string,
        calculated_risk_level: (args.data.calculated_risk_level as number) ?? 0,
        robocall_confidence: (args.data.robocall_confidence as number | null) ?? null,
        blocked_prefix_id: (args.data.blocked_prefix_id as number | null) ?? null,
        carrier_name: (args.data.carrier_name as string | null) ?? null,
        line_type: (args.data.line_type as string | null) ?? null,
        risk_score: (args.data.risk_score as number) ?? 0,
        risk_level: (args.data.risk_level as string | null) ?? null,
      };
      this.calls.push(row);
      return row;
    },

    update: async (args: {
      where: { call_id: number };
      data: Record<string, unknown>;
    }): Promise<CallRow> => {
      const call = this.calls.find((candidate) => candidate.call_id === args.where.call_id);
      if (!call) throw new Error('call not found');
      Object.assign(call, args.data);
      return call;
    },

    updateMany: async (args: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }): Promise<{ count: number }> => {
      const matched = this.calls.filter((call) => matchesWhere(call, args.where));
      for (const call of matched) {
        Object.assign(call, args.data);
      }
      return { count: matched.length };
    },
  };

  telephonyTokenLog = {
    create: async (args: { data: Record<string, unknown> }): Promise<TelephonyTokenLogRow> => {
      const row: TelephonyTokenLogRow = {
        token_log_id: this.nextTelephonyTokenLogId++,
        user_id: args.data.user_id as number,
        token_identifier: args.data.token_identifier as string,
        issued_at: (args.data.issued_at as Date) ?? new Date(),
        expires_at: args.data.expires_at as Date,
      };
      this.telephonyTokenLogs.push(row);
      return row;
    },

    findMany: async (args: {
      where: Record<string, unknown>;
    }): Promise<TelephonyTokenLogRow[]> =>
      this.telephonyTokenLogs.filter((row) => matchesWhere(row, args.where)),

    findFirst: async (args: {
      where: Record<string, unknown>;
      orderBy?: Record<string, string>;
    }): Promise<TelephonyTokenLogRow | null> => {
      const rows = this.telephonyTokenLogs.filter((row) => matchesWhere(row, args.where));
      const [key, order] = Object.entries(args.orderBy ?? {})[0] ?? ['token_log_id', 'asc'];
      rows.sort((a, b) => {
        const left = a[key as keyof TelephonyTokenLogRow];
        const right = b[key as keyof TelephonyTokenLogRow];
        if (left === right) return 0;
        const smaller = left < right ? -1 : 1;
        return order === 'desc' ? -smaller : smaller;
      });
      return rows[0] ?? null;
    },
  };

  listMembership = {
    findUnique: async (args: {
      where: { user_id_number_hash: { user_id: number; number_hash: string } };
    }): Promise<ListMembershipRow | null> => {
      const { user_id, number_hash } = args.where.user_id_number_hash;
      return (
        this.listMemberships.find(
          (row) => row.user_id === user_id && row.number_hash === number_hash,
        ) ?? null
      );
    },

    findMany: async (args: {
      where: { user_id: number };
      select?: Record<string, boolean>;
    }): Promise<ListMembershipRow[]> =>
      this.listMemberships.filter((row) => row.user_id === args.where.user_id),

    upsert: async (args: {
      where: { user_id_number_hash: { user_id: number; number_hash: string } };
      create: Record<string, unknown>;
      update: Record<string, unknown>;
    }): Promise<ListMembershipRow> => {
      const { user_id, number_hash } = args.where.user_id_number_hash;
      const existing = this.listMemberships.find(
        (row) => row.user_id === user_id && row.number_hash === number_hash,
      );
      if (existing) {
        Object.assign(existing, args.update);
        return existing;
      }
      const row: ListMembershipRow = {
        membership_id: this.nextMembershipId++,
        user_id,
        list_type: args.create.list_type as 'ALLOW' | 'BLOCK',
        number_hash,
        created_at: new Date(),
      };
      this.listMemberships.push(row);
      return row;
    },

    deleteMany: async (args: {
      where: { user_id: number; number_hash: string; list_type?: string };
    }): Promise<{ count: number }> => {
      const before = this.listMemberships.length;
      this.listMemberships = this.listMemberships.filter(
        (row) =>
          !(
            row.user_id === args.where.user_id &&
            row.number_hash === args.where.number_hash &&
            (args.where.list_type === undefined || row.list_type === args.where.list_type)
          ),
      );
      return { count: before - this.listMemberships.length };
    },
  };

  phoneNumber = {
    findUnique: async (args: {
      where: { phone_number: string };
    }): Promise<PhoneNumberRow | null> =>
      this.phoneNumbers.find((row) => row.phone_number === args.where.phone_number) ?? null,
  };

  voicemail = {
    create: async (args: { data: Record<string, unknown> }): Promise<VoicemailRow> => {
      const row: VoicemailRow = {
        voicemail_id: this.nextVoicemailId++,
        call_id: args.data.call_id as number,
        transcript_text: (args.data.transcript_text as string) ?? '',
        duration_seconds: (args.data.duration_seconds as number) ?? 0,
        download_status: (args.data.download_status as string) ?? 'PENDING',
        recorded_at: (args.data.recorded_at as Date) ?? new Date(),
      };
      this.voicemails.push(row);
      return row;
    },
  };

  /**
   * Spec 020: the filtering configuration and the exception snapshot.
   *
   * A single row per user, like the table. `update` and `upsert` merge the given
   * columns over the stored row, which is enough for the service's reads
   * (`findUnique`, `findMany` with an expiry filter) and its three writes.
   */
  filteringConfig = {
    findUnique: async (args: {
      where: { user_id: number };
    }): Promise<FilteringConfigRow | null> => {
      const row = this.filteringConfigs.find((entry) => entry.user_id === args.where.user_id);
      return row === undefined ? null : { ...row };
    },

    findMany: async (args: {
      where: { temp_exception_active?: boolean; exception_expires_at?: { lte: Date } };
    } = { where: {} }): Promise<FilteringConfigRow[]> => {
      return this.filteringConfigs
        .filter((row) => {
          const where = args.where ?? {};
          if (
            where.temp_exception_active !== undefined &&
            row.temp_exception_active !== where.temp_exception_active
          ) {
            return false;
          }
          if (where.exception_expires_at?.lte !== undefined) {
            const expiry = row.exception_expires_at;
            if (expiry === null || expiry.getTime() > where.exception_expires_at.lte.getTime()) {
              return false;
            }
          }
          return true;
        })
        .map((row) => ({ ...row }));
    },

    upsert: async (args: {
      where: { user_id: number };
      create: Record<string, unknown>;
      update: Record<string, unknown>;
    }): Promise<FilteringConfigRow> => {
      const existing = this.filteringConfigs.find(
        (row) => row.user_id === args.where.user_id,
      );
      if (existing !== undefined) {
        Object.assign(existing, args.update);
        return { ...existing };
      }
      const row = this.seedFilteringConfig({
        user_id: args.where.user_id,
        ...(args.create as Partial<FilteringConfigRow>),
      });
      return { ...row };
    },

    update: async (args: {
      where: { user_id: number };
      data: Record<string, unknown>;
    }): Promise<FilteringConfigRow> => {
      const existing = this.filteringConfigs.find(
        (row) => row.user_id === args.where.user_id,
      );
      if (existing === undefined) {
        throw new Error(`FilteringConfig for user ${args.where.user_id} not found`);
      }
      Object.assign(existing, args.data);
      return { ...existing };
    },
  };

  screening = {
    findUnique: async (args: {
      where: { call_id: number };
    }): Promise<ScreeningRow | null> =>
      this.screenings.find((row) => row.call_id === args.where.call_id) ?? null,

    upsert: async (args: {
      where: { call_id: number };
      create: Record<string, unknown>;
      update: Record<string, unknown>;
    }): Promise<ScreeningRow> => {
      const existing = this.screenings.find((row) => row.call_id === args.where.call_id);
      if (existing) {
        Object.assign(existing, args.update);
        return existing;
      }
      const row: ScreeningRow = {
        screening_id: this.nextScreeningId++,
        call_id: args.where.call_id,
        tts_user_response: (args.create.tts_user_response as string) ?? '',
        full_transcript: (args.create.full_transcript as string) ?? '',
        name_match: (args.create.name_match as string | null) ?? null,
        created_at: new Date(),
      };
      this.screenings.push(row);
      return row;
    },
  };

  $transaction = async (arg: unknown): Promise<unknown> => {
    if (typeof arg === 'function') {
      return (arg as (tx: InMemoryPrisma) => Promise<unknown>)(this);
    }
    return Promise.all(arg as Array<Promise<unknown>>);
  };
}
