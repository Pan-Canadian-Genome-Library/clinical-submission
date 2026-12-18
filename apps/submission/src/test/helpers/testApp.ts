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

import './setupEnv.js';

import type { Server } from 'node:http';
import { mock } from 'node:test';

import { errorHandler } from '@overture-stack/lyric';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import express, { type Express } from 'express';

import { logger } from '@/common/logger.js';
import { lyricProvider } from '@/core/provider.js';
import { connectToDb, getDbInstance } from '@/db/index.js';

export const AUTHZ_ENDPOINT = process.env.AUTHZ_ENDPOINT ?? '';

type TestUser = {
	token: string;
	isAdmin?: boolean;
	editableStudies?: string[];
	readableStudies?: string[];
};

/**
 * Users the fake AuthZ service knows about, keyed by the bearer token each one sends.
 */
export const TEST_USERS = {
	admin: { token: 'admin-token', isAdmin: true },
	writer: { token: 'writer-token', editableStudies: ['STUDY-A'], readableStudies: ['STUDY-A'] },
	reader: { token: 'reader-token', readableStudies: ['STUDY-A'] },
	// Can write to STUDY-A but only read STUDY-B
	writerAReaderB: {
		token: 'writer-a-reader-b-token',
		editableStudies: ['STUDY-A'],
		readableStudies: ['STUDY-A', 'STUDY-B'],
	},
	outsider: { token: 'outsider-token' },
} satisfies Record<string, TestUser>;

export type TestUserName = keyof typeof TEST_USERS;

/**
 * Services the fake AuthZ service knows about, with the service token AuthZ issued to each one.
 */
export const TEST_SERVICES = {
	indexer: { serviceId: 'test-indexer', serviceToken: 'indexer-service-token' },
};

export const isTestUserName = (name: string): name is TestUserName => name in TEST_USERS;

const authZUserResponse = (name: string, user: TestUser) => ({
	userinfo: {
		emails: [],
		pcgl_id: name,
		data_admin: user.isAdmin ?? false,
	},
	study_authorizations: {
		editable_studies: user.editableStudies ?? [],
		readable_studies: user.readableStudies ?? [],
	},
	dac_authorizations: [],
	groups: [],
});

/**
 * Answers the AuthZ service's HTTP calls from `TEST_USERS`, and lets every other request, such as
 * the ones the tests send to the server under test, through untouched.
 */
export const stubAuthZ = () => {
	const originalFetch = globalThis.fetch;

	return mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
		const url = input instanceof Request ? input.url : String(input);

		if (!url.startsWith(AUTHZ_ENDPOINT)) {
			return originalFetch(input, init);
		}

		// This API fetching its own service token
		if (url.endsWith('/verify') && init?.method === 'POST') {
			return Response.json({ token: 'test-service-token' });
		}

		// Verifying the token of a service calling this API. AuthZ answers 403 for a service ID it does not know.
		if (url.endsWith('/verify')) {
			const serviceId = decodeURIComponent(new URL(url).pathname.split('/').at(-2) ?? '');
			const service = Object.values(TEST_SERVICES).find((candidate) => candidate.serviceId === serviceId);
			if (!service) {
				return Response.json({ error: 'Service not found' }, { status: 403 });
			}
			const serviceToken = new Headers(init?.headers).get('X-Service-Token');
			return Response.json({ result: serviceToken === service.serviceToken });
		}

		const bearer = new Headers(init?.headers).get('Authorization')?.replace('Bearer ', '');
		const match = Object.entries(TEST_USERS).find(([, user]) => user.token === bearer);

		return match ? Response.json(authZUserResponse(match[0], match[1])) : Response.json({}, { status: 401 });
	});
};

/**
 * Connects the app's database handle to an address nothing listens on, so any query that is not
 * stubbed fails loudly instead of reaching a real database.
 */
export const connectTestDb = () => connectToDb('postgresql://test:test@127.0.0.1:5999/test');

const parseBody = (text: string): unknown => {
	try {
		return text === '' ? undefined : JSON.parse(text);
	} catch {
		return text;
	}
};

const pgDialect = new PgDialect();

/**
 * Answers `db.select().from(table)...` queries with the rows given for that table, whatever the
 * joins or ordering that follow. A query on any other table throws, so a query the test did not
 * expect fails loudly. Needs `connectTestDb()` to have been called.
 *
 * The rows callback receives the values bound in the query's `where` condition, such as the value
 * compared by `eq(column, value)`, so it can answer differently per lookup. It receives an empty
 * array when the query has no condition.
 */
export const stubDbTables = (
	tables: ReadonlyArray<readonly [table: unknown, rows: (conditionValues: unknown[]) => unknown[]]>,
) =>
	mock.method(getDbInstance(), 'select', () => ({
		from: (table: unknown) => {
			const rows = tables.find(([candidate]) => candidate === table)?.[1];
			if (!rows) {
				throw new Error('Unexpected database query in a test, add the table to stubDbTables');
			}

			let conditionValues: unknown[] = [];
			const query = {
				then: (resolve: (rows: unknown[]) => unknown, reject: (error: unknown) => unknown) =>
					Promise.resolve(rows(conditionValues)).then(resolve, reject),
				where: (condition?: SQL) => {
					conditionValues = condition ? pgDialect.sqlToQuery(condition).params : [];
					return query;
				},
				leftJoin: () => query,
				orderBy: () => query,
				limit: () => query,
				offset: () => query,
			};
			return query;
		},
	}));

/**
 * Stops the pool of worker threads that importing the Lyric provider starts, and that otherwise
 * keeps the test process alive. Resolves once the pool is shut down and the workers' output is in.
 */
export const stopLyricWorkers = async (): Promise<void> => {
	// Shutting the pool down while it is still starting leaves a worker behind, because Lyric sends it
	// its configuration afterwards, so first wait for the pool to be ready. Any worker task does that,
	// this one fails fast as the submission does not exist and there is no database.
	// That failure is logged by Lyric as an error. It is expected, so those two log sources are muted
	// while the pool stops.
	const write = process.stdout.write.bind(process.stdout);
	const expectedLogs = /WORKER_POOL_MANAGER|ACTIVE_SUBMISSION_REPOSITORY/;
	const mutedWrite = mock.method(
		process.stdout,
		'write',
		(chunk: string | Uint8Array, encoding?: BufferEncoding, callback?: (error?: Error | null) => void) =>
			expectedLogs.test(String(chunk)) ? true : write(chunk, encoding, callback),
	);

	try {
		await lyricProvider.configs.workerPool.dataValidation({ submissionId: -1 });
		await lyricProvider.shutdown();
		// The workers' output reaches this process a moment after they are done
		await new Promise((resolve) => setTimeout(resolve, 50));
	} finally {
		mutedWrite.mock.restore();
	}
};

export type TestServer = {
	baseUrl: string;
	close: () => Promise<void>;
	request: (
		method: string,
		path: string,
		options?: { as?: TestUserName; body?: unknown; headers?: Record<string, string> },
	) => Promise<{ status: number; body: unknown }>;
};

/**
 * Starts the routers on an ephemeral port, with the same error handler the real server uses.
 */
export const startTestServer = async (mountRoutes: (app: Express) => void): Promise<TestServer> => {
	// Denied requests are logged by the auth middleware, keep that out of the test output
	mock.method(logger, 'error', () => undefined);
	mock.method(logger, 'warn', () => undefined);
	mock.method(logger, 'info', () => undefined);

	const app = express();
	mountRoutes(app);
	app.use(errorHandler);

	const server = await new Promise<Server>((resolve) => {
		const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
	});

	const address = server.address();
	if (address === null || typeof address === 'string') {
		throw new Error('Test server did not start on a TCP port');
	}
	const baseUrl = `http://127.0.0.1:${address.port}`;

	return {
		baseUrl,
		close: async () => {
			await new Promise<void>((resolve) => {
				server.close(() => resolve());
				server.closeAllConnections();
			});
			await stopLyricWorkers();
		},
		request: async (method, path, options = {}) => {
			const headers: Record<string, string> = { ...options.headers };
			if (options.as) {
				headers.Authorization = `Bearer ${TEST_USERS[options.as].token}`;
			}
			if (options.body !== undefined) {
				headers['Content-Type'] = 'application/json';
			}

			const response = await fetch(`${baseUrl}${path}`, {
				method,
				headers,
				body: options.body === undefined ? undefined : JSON.stringify(options.body),
			});

			const text = await response.text();
			return { status: response.status, body: parseBody(text) };
		},
	};
};
