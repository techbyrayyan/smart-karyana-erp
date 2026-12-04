import crypto from 'crypto';
import User from '../models/User.js';
import ShopProfile from '../models/ShopProfile.js';
import AuditLog from '../models/AuditLog.js';
import { signJwtToken, ServerConfigError } from '../lib/jwt.js';

function constantTimeMatch(provided = '', expected = '') {
  if (!provided || !expected) return false;
  const a = Buffer.from(String(provided), 'utf8');
  const b = Buffer.from(String(expected), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Authenticate existing user or perform protected first-owner bootstrap when explicitly authorized
 * by BOOTSTRAP_ADMIN_SECRET. Public requests cannot freely create the first owner account.
 */
export async function authenticateOrBootstrap({ username, password, bootstrapSecret = '' }) {
  const cleanUsername = String(username || '').toLowerCase().trim();
  const cleanPassword = String(password || '');

  if (!cleanUsername || !cleanPassword) {
    return { status: 400, body: { success: false, message: 'Username and password required' } };
  }

  // Ensure JWT_SECRET is configured before issuing any token
  try {
    // Check owner count first
    const ownerCount = await User.countDocuments({ role: 'owner' });

    if (ownerCount === 0) {
      const configuredBootstrapSecret = (process.env.BOOTSTRAP_ADMIN_SECRET || '').trim();
      if (!configuredBootstrapSecret) {
        return {
          status: 503,
          body: {
            success: false,
            message:
              'Initial store setup is locked: BOOTSTRAP_ADMIN_SECRET is not configured on the server.',
          },
        };
      }

      if (!constantTimeMatch(bootstrapSecret, configuredBootstrapSecret)) {
        return {
          status: 403,
          body: {
            success: false,
            message: 'Forbidden: A valid bootstrap secret is required to initialize the first owner account.',
          },
        };
      }

      if (cleanPassword.length < 6) {
        return {
          status: 400,
          body: { success: false, message: 'Owner password must be at least 6 characters.' },
        };
      }

      let profile = await ShopProfile.findOne();
      if (!profile) {
        profile = await ShopProfile.create({
          storeName: 'Smart Khata Kiryana Store',
          ownerName: cleanUsername,
        });
      }

      const newUser = await User.create({
        username: cleanUsername,
        password: cleanPassword,
        role: 'owner',
        isActive: true,
        tokenVersion: 0,
        shopId: profile._id,
      });

      const token = signJwtToken({
        userId: newUser._id,
        tokenVersion: newUser.tokenVersion || 0,
      });

      await AuditLog.create({
        action: 'INITIAL_OWNER_BOOTSTRAP',
        entityType: 'Auth',
        entityId: String(newUser._id),
        shopId: profile._id,
        changes: { username: newUser.username },
        performedBy: newUser.username,
      });

      return {
        status: 201,
        body: {
          success: true,
          message: 'Owner account initialized',
          token,
          user: {
            id: newUser._id,
            username: newUser.username,
            role: newUser.role,
            shopId: profile._id,
          },
          profile,
        },
      };
    }

    // Standard login for existing users
    const user = await User.findOne({ username: cleanUsername });
    if (!user || !user.password) {
      return { status: 401, body: { success: false, message: 'Invalid username or password' } };
    }

    if (user.isActive === false) {
      return { status: 403, body: { success: false, message: 'User account is disabled or revoked' } };
    }

    const isMatch = await user.comparePassword(cleanPassword);
    if (!isMatch) {
      return { status: 401, body: { success: false, message: 'Invalid username or password' } };
    }

    const profileFilter = user.shopId ? { _id: user.shopId } : {};
    let profile = await ShopProfile.findOne(profileFilter);
    if (!profile && !user.shopId) {
      profile = await ShopProfile.create({
        storeName: 'Smart Khata Kiryana Store',
        ownerName: user.username,
      });
    }

    const token = signJwtToken({
      userId: user._id,
      tokenVersion: user.tokenVersion || 0,
    });

    return {
      status: 200,
      body: {
        success: true,
        message: 'Login successful',
        token,
        user: {
          id: user._id,
          username: user.username,
          role: user.role,
          shopId: user.shopId || null,
        },
        profile,
      },
    };
  } catch (err) {
    if (err instanceof ServerConfigError) {
      return { status: 500, body: { success: false, message: err.message } };
    }
    throw err;
  }
}
