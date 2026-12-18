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

export const oidcUserInfoResponseSchema = zod.object({
	sub: zod.string(),
	given_name: zod.string().optional(),
	family_name: zod.string().optional(),
	email: zod.string().optional(),
	idp_name: zod.string().optional(),
});
export type OIDCUserInfoResponse = zod.infer<typeof oidcUserInfoResponseSchema>;

export const oidcTokenResponseSchema = zod
	.object({
		access_token: zod.string(),
		refresh_token: zod.string(),
		refresh_token_iat: zod.number(),
		id_token: zod.string(),
		refresh_token_lifetime: zod.number(),
	})
	.or(
		zod.object({
			error: zod.string(),
			error_description: zod.string(),
		}),
	);
export type OIDCTokenResponse = zod.infer<typeof oidcTokenResponseSchema>;
