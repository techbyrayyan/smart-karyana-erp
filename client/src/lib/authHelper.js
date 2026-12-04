import connectDB from './db.js';
import User from '../models/User.js';
import { verifyJwtToken, ServerConfigError } from './jwt.js';

/**
 * Verify JWT signature and validate user status/role/shopId against trusted MongoDB records.
 * Fails securely if JWT_SECRET is missing or user is revoked/disabled.
 */
export async function verifyAuth(request) {
  const authHeader = request.headers.get('authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return { error: 'Authentication token required', status: 401 };
  }

  const token = authHeader.split(' ')[1];
  if (!token) {
    return { error: 'Authentication token required', status: 401 };
  }

  let decoded;
  try {
    decoded = verifyJwtToken(token);
  } catch (err) {
    if (err instanceof ServerConfigError) {
      return { error: err.message, status: 500 };
    }
    return { error: 'Unauthorized: Session expired or invalid token', status: 401 };
  }

  if (!decoded || !decoded.userId) {
    return { error: 'Invalid user session', status: 401 };
  }

  await connectDB();

  const user = await User.findById(decoded.userId)
    .select('_id username role isActive shopId tokenVersion')
    .lean();

  if (!user) {
    return { error: 'Unauthorized: User account does not exist', status: 401 };
  }

  if (user.isActive === false) {
    return { error: 'Forbidden: User account is disabled or revoked', status: 403 };
  }

  const dbTokenVersion = Number(user.tokenVersion) || 0;
  if (typeof decoded.tokenVersion === 'number' && decoded.tokenVersion !== dbTokenVersion) {
    return { error: 'Unauthorized: Session has been revoked', status: 401 };
  }

  return {
    user: {
      _id: user._id,
      id: user._id,
      username: user.username,
      role: user.role,
      shopId: user.shopId || null,
    },
  };
}
