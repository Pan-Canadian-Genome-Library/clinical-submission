/*
 * Copyright (c) 2025 The Ontario Institute for Cancer Research. All rights reserved
 *
 * This program and the accompanying materials are made available under the terms of
 * the GNU Affero General Public License v3.0. You should have received a copy of the
 * GNU Affero General Public License along with this program.
 *  If not, see <http://www.gnu.org/licenses/>.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY
 * EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES
 * OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT
 * SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT,
 * INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED
 * TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS;
 * OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER
 * IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN
 * ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */

import { NextFunction, Request, Response } from 'express';

import {
	extractAccessTokenFromHeader,
	extractAccessTokenFromSession,
	extractServiceCredentialsFromHeader,
	hasServiceAuthHeaders,
	type PCGLRequestAuth,
	type PCGLRequestWithUser,
	type PCGLUserAuthorizationResult,
} from '@/auth/index.js';
import { logger } from '@/common/logger.js';
import { authConfig } from '@/config/authConfig.js';
import { lyricProvider } from '@/core/provider.js';
import { fetchUserData, verifyServiceToken } from '@/external/pcglAuthZClient.js';

declare module 'express-serve-static-core' {
	interface Request {
		/**
		 * Outcome of `authMiddleware` or `sessionAuthMiddleware` for this request. Undefined when neither ran on the
		 * route, or auth is disabled.
		 */
		auth?: PCGLRequestAuth;
	}
}

/**
 * Logs an error thrown while authenticating a request, at a level matching its cause:
 * - warn for rejected credentials or permissions
 * - info for other client errors, such as malformed requests or users not registered in AuthZ
 * - error for everything else, such as AuthZ being unreachable or responding with malformed data
 */
const logAuthError = (error: unknown): void => {
	const { errors } = lyricProvider.utils;
	if (error instanceof errors.Unauthorized || error instanceof errors.Forbidden) {
		logger.warn(error);
		return;
	}
	if (error instanceof errors.BadRequest || error instanceof errors.NotFound) {
		logger.info(error);
		return;
	}
	logger.error(error);
};

/**
 * Middleware to handle authentication, storing the result in `req.auth` and the user in `req.user`.
 *
 * A request authenticates with exactly one mechanism, chosen by the credentials it includes:
 * - Service requests: requests with the service ID and service token headers. The token is verified with AuthZ and
 *   the result is added to `req.auth.service`. Verified services skip the user checks, including `requireAdmin`.
 * - User requests: requests without service headers. An access token is required, read from the browser session or,
 *   when the session has none, the `Authorization` bearer token. The user information returned from AuthZ is added
 *   to `req.user` and `req.auth.user`. When `requireAdmin` is `true`, only admin users are allowed.
 *
 * Failure cases:
 * - 400 Bad Request when the request includes service headers along with an `Authorization` header or a session
 *   access token.
 * - 400 Bad Request when the request includes service headers and `allowServices` is `false`.
 * - 401 Unauthorized when only one of the two service headers is present, or the service token fails verification.
 * - 401 Unauthorized when a user request has no access token, or AuthZ rejects the access token.
 * - 403 Forbidden when `requireAdmin` is `true` and the user is not an admin.
 *
 * Any additional checks for user or service permissions must be done on the controller level from `req.auth`
 * or `req.user`. When auth is disabled, the middleware does nothing.
 */
export const authMiddleware = ({
	requireAdmin = false,
	allowServices = false,
}: { requireAdmin?: boolean; allowServices?: boolean } = {}) => {
	const { enabled } = authConfig;
	return async (req: PCGLRequestWithUser, _: Response, next: NextFunction) => {
		try {
			// If auth is disabled, then skip fetching user information
			if (!enabled) {
				return next();
			}

			// Presence of the Authorization header is checked directly, not through extractAccessTokenFromHeader,
			// so that a non-Bearer Authorization value still counts as user credentials
			const hasUserCredentials =
				req.get('authorization') !== undefined || extractAccessTokenFromSession(req) !== undefined;
			const isServiceRequest = hasServiceAuthHeaders(req);

			if (isServiceRequest && hasUserCredentials) {
				throw new lyricProvider.utils.errors.BadRequest(
					'Requests must use either a user access token or service credentials, not both.',
				);
			}

			if (isServiceRequest && !allowServices) {
				throw new lyricProvider.utils.errors.BadRequest('Service credentials are not accepted on this endpoint.');
			}

			if (isServiceRequest) {
				const serviceCredentials = extractServiceCredentialsFromHeader(req);
				if (!serviceCredentials) {
					// Unreachable while hasServiceAuthHeaders is true, but narrows the type for the code below
					throw new lyricProvider.utils.errors.Unauthorized('No service credentials were provided.');
				}

				const { serviceId, serviceToken } = serviceCredentials;
				const verified = await verifyServiceToken(serviceId, serviceToken);
				req.auth = { service: { serviceId, verified } };

				if (!verified) {
					throw new lyricProvider.utils.errors.Unauthorized(
						'The service token is not valid for the requesting service.',
					);
				}

				return next();
			}

			// can use session tokens or authorization header bearer tokens
			const token = extractAccessTokenFromSession(req) || extractAccessTokenFromHeader(req);
			if (!token) {
				throw new lyricProvider.utils.errors.Unauthorized('No access token provided');
			}

			const result = await fetchUserData(token);
			req.user = result.user;
			req.auth = { user: result.user };

			if (requireAdmin && !result.user?.isAdmin) {
				throw new lyricProvider.utils.errors.Forbidden('You must be an admin user to use this endpoint.');
			}

			return next();
		} catch (error) {
			logAuthError(error);
			next(error);
			return;
		}
	};
};

/**
 * Middleware to handle authentication from Submission UI that returns PCGLUserSessionResult to req.user.
 * The middleware validates whether a token exists, in the browser session;
 * if valid, the user information returned from the authz service is added to `req.user`.
 * Optionally, when `requireAdmin` is `true`, the middleware restricts access to admin users only.
 * Any additional checks for user permissions must be done on the controller level from the passed `req.user` object
 *
 * @param requireAdmin Boolean for if the user must be an admin or not
 */
export const sessionAuthMiddleware = ({ requireAdmin = false }: { requireAdmin?: boolean } = {}) => {
	const { enabled } = authConfig;
	return async (req: PCGLRequestWithUser, _: Response, next: NextFunction) => {
		try {
			// If auth is disabled, then skip fetching user information
			if (!enabled) {
				return next();
			}

			// only uses session tokens, not authorization header bearer tokens
			const token = extractAccessTokenFromSession(req);
			if (!token) {
				throw new lyricProvider.utils.errors.Unauthorized('No access token provided');
			}

			const result = await fetchUserData(token);
			req.user = result.user;
			req.auth = { user: result.user };

			if (requireAdmin && !result.user?.isAdmin) {
				throw new lyricProvider.utils.errors.Forbidden('You must be an admin user to use this endpoint.');
			}

			return next();
		} catch (error) {
			logAuthError(error);
			next(error);
			return;
		}
	};
};

/**
 * Auth Middleware that checks specifically for lyric endpoints
 * Used for lyric endpoints, and is provided as a custom configuration in the appConfig of lyricProvider
 *
 * @param req request object
 * @returns
 */
export const lyricAuthMiddleware = async (req: Request): Promise<PCGLUserAuthorizationResult> => {
	const { enabled } = authConfig;

	try {
		// If auth is disabled, then skip fetching user information
		if (!enabled) {
			return {
				user: undefined,
			};
		}

		const token = extractAccessTokenFromHeader(req);

		if (!token) {
			return {
				errorCode: 401,
				errorMessage: 'Unauthorized: No token provided',
			};
		}

		const result = await fetchUserData(token);

		return result;
	} catch (error) {
		logAuthError(error);
		// AuthZ rejecting the access token means the user is not authenticated
		if (error instanceof lyricProvider.utils.errors.Unauthorized) {
			return {
				errorCode: 401,
				errorMessage: error.message,
			};
		}
		return {
			errorCode: 403,
			errorMessage: 'Forbidden: Invalid token',
		};
	}
};
