import jwt from 'jsonwebtoken';

export class ServerConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ServerConfigError';
    this.statusCode = 500;
    this.code = 'SERVER_CONFIG_ERROR';
  }
}

/**
 * Retrieve JWT_SECRET strictly from environment variables.
 * Never falls back to a public hardcoded secret.
 */
export function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret || typeof secret !== 'string' || secret.trim().length < 16) {
    throw new ServerConfigError(
      'Server authentication is not configured: JWT_SECRET environment variable is missing or invalid.'
    );
  }
  return secret;
}

export function signJwtToken(payload, options = { expiresIn: '30d' }) {
  const secret = getJwtSecret();
  return jwt.sign(payload, secret, options);
}

export function verifyJwtToken(token) {
  const secret = getJwtSecret();
  return jwt.verify(token, secret);
}
