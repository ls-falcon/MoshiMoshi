import { Injectable, Logger } from '@nestjs/common';
import * as argon2 from 'argon2';

@Injectable()
export class PasswordHasherService {
  private readonly logger = new Logger(PasswordHasherService.name);

  /**
   * Hashes a raw password using Argon2id with memory-hard parameters.
   *
   * Never logs the password or the resulting hash (RF-2, RF-23).
   *
   * @param password Raw plaintext password.
   * @returns Salted Argon2id hash.
   */
  async hashPassword(password: string): Promise<string> {
    const hash = await argon2.hash(password, {
      type: argon2.argon2id,
      memoryCost: 65536, // 64 MB
      timeCost: 3,
      parallelism: 1,
    });
    this.logger.log('Password hashed with Argon2id');
    return hash;
  }

  /**
   * Verifies a raw password against an Argon2id hash.
   *
   * Never logs the password or the hash. A malformed hash is reported as a
   * mismatch rather than propagated, so a corrupt `password_hash` column cannot
   * become a distinguishable error signal for an attacker.
   *
   * @param password Raw plaintext password.
   * @param hash Argon2id hash.
   * @returns True if password matches hash, false otherwise.
   */
  async verifyPassword(password: string, hash: string): Promise<boolean> {
    let matches: boolean;
    try {
      matches = await argon2.verify(hash, password);
    } catch {
      this.logger.warn('Password verification failed: malformed Argon2id hash');
      return false;
    }

    if (matches) {
      this.logger.log('Password verification succeeded');
    } else {
      this.logger.warn('Password verification failed: hash mismatch');
    }
    return matches;
  }
}
