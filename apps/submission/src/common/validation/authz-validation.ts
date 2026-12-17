/*
 * Copyright (c) 2026 The Ontario Institute for Cancer Research. All rights reserved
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

import { z as zod } from 'zod';

export const authZUserInfo = zod.object({
	userinfo: zod.object({
		emails: zod.array(
			zod
				.object({
					type: zod.string(),
					address: zod.string(),
				})
				.optional(),
		),
		pcgl_id: zod.string(),
		data_admin: zod.boolean().default(false),
	}),
	study_authorizations: zod.object({
		editable_studies: zod.array(zod.string()).optional(),
		readable_studies: zod.array(zod.string()).optional(),
	}),
	dac_authorizations: zod
		.array(
			zod.object({
				study_id: zod.string(),
				start_date: zod.string(),
				end_date: zod.string(),
			}),
		)
		.optional()
		.default([]),
	groups: zod
		.array(
			zod.object({
				description: zod.string().optional(),
				id: zod.number().int().optional(),
				name: zod.string(),
			}),
		)
		.optional()
		.default([]),
});

export type UserDataResponseSchemaType = zod.infer<typeof authZUserInfo>;
export type Groups = Pick<UserDataResponseSchemaType, 'groups'>;

export type PCGLAuthZUserInfoResponse = zod.infer<typeof authZUserInfo>;

export const authZStudyAuthorizationResponse = zod.object({
	dac_id: zod.string().optional().nullable(),
	data_submitters: zod.array(zod.string()),
	creation_date: zod.string(),
	study_id: zod.string(),
	team_members: zod.array(zod.string()),
});
export type PCGLAuthZStudyAuthorizationResponse = zod.infer<typeof authZStudyAuthorizationResponse>;

export const authzStudyAuthorizationRequest = authZStudyAuthorizationResponse.extend({
	creation_date: authZStudyAuthorizationResponse.shape.creation_date.optional(),
});
export type PCGLAuthZStudyAuthorizationRequest = zod.infer<typeof authzStudyAuthorizationRequest>;

/**
 * AuthZ `POST /service/{service_id}/verify` response containing a new service token.
 */
export const ServiceTokenResponse = zod.object({
	token: zod.string(),
});
export type ServiceTokenResponse = zod.infer<typeof ServiceTokenResponse>;

/**
 * AuthZ response to verifying a service token. `result` is true when the token belongs to the service.
 */
export const ServiceTokenVerificationResponse = zod.object({
	result: zod.boolean(),
});
export type ServiceTokenVerificationResponse = zod.infer<typeof ServiceTokenVerificationResponse>;

/**
 * Error body returned by AuthZ, e.g. `{ "error": "Service UUID does not match service name" }`.
 */
export const AuthZErrorResponse = zod.object({
	error: zod.string(),
});
export type AuthZErrorResponse = zod.infer<typeof AuthZErrorResponse>;
