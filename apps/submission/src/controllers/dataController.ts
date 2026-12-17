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

import {
	type DataRecordNested,
	isDataRecordValue,
	type SubmittedDataPaginatedResponse,
	type SubmittedDataResponse,
	VIEW_TYPE,
} from '@overture-stack/lyric';

import { hasAllowedAccess, isAuthorizedService } from '@/auth/index.js';
import { asArray, convertToViewType } from '@/common/formatUtils.js';
import { getDataById } from '@/common/validation/data-validation.js';
import { env } from '@/config/envConfig.js';
import { lyricProvider } from '@/core/provider.js';
import { getDbInstance } from '@/db/index.js';
import type { IDGenerationConfigRecord } from '@/db/types.js';
import { generateEntityHash } from '@/internal/id-manager/utils.js';
import { validateRequest } from '@/middleware/requestValidation.js';
import {
	excludeRestrictedEntityNames,
	findRestrictedFilterFields,
	getRestrictedFieldNames,
	isRestrictedEntityName,
	type SchemaFields,
	shouldRestrictStudyData,
	stripRestrictedData,
} from '@/service/accessRestrictionService.js';
import iimService from '@/service/idManagerService.js';
import { studyService } from '@/service/studyService.js';

const defaultPage = 1;
const defaultPageSize = 20;
const defaultView = VIEW_TYPE.Values.flat;

/**
 * Fetches the schemas of the category's active Data Dictionary.
 *
 * @param categoryId The category ID of the dictionary to fetch.
 * @returns An array of the dictionary's schemas, or an empty array if the category has no active dictionary.
 */
const getActiveDictionarySchemas = async (categoryId: number): Promise<SchemaFields[]> => {
	const currentDictionary = await lyricProvider.services.dictionary.getActiveDictionaryByCategory(categoryId);
	return currentDictionary?.dictionary ?? [];
};

/**
 * Adds internal PCGL system IDs, then strips restricted entities/fields when `restrict` is true.
 * The restricted fields are every submitter ID field in the ID manager config, plus
 * `submitter_participant_id`.
 * Order matters: stripping must run after sanitizing, since sanitizing still needs to read the
 * original value of a restricted field (e.g. `submitter_participant_id`) to look up its
 * generated ID before that field is removed.
 */
const sanitizeAndStripRestricted = async (
	records: SubmittedDataResponse[],
	restrict: boolean,
	loadedIimConfigs?: IDGenerationConfigRecord[],
): Promise<SubmittedDataResponse[]> => {
	// Reuse the configs when the handler already loaded them for the same request
	const iimConfigs = loadedIimConfigs ?? (await iimService(getDbInstance()).getAllIIMConfigs());
	const sanitizedResult = await SanitizeLyricIdsWithInternal(records, iimConfigs);
	return restrict ? stripRestrictedData(sanitizedResult, getRestrictedFieldNames(iimConfigs)) : sanitizedResult;
};

const getDataIdExists = validateRequest(getDataById, async (req, res, next) => {
	const db = getDbInstance();
	const iimRepo = iimService(db);

	try {
		const { studyId, entityName, externalId } = req.params;

		const idConfigResult = await iimRepo.getIIMConfig(entityName);
		const idConfig = idConfigResult[0];

		//  Check if entityName exists
		if (!idConfig) {
			res.status(200).send(false);
			return;
		}

		const idmHash = generateEntityHash(
			{ entityName: idConfig.entityName, studyId, value: String(externalId) },
			env.ID_MANAGER_SECRET,
		);

		const generatedIdentifierResult = await iimRepo.getIDByHash(idmHash);

		// Check if an ID has been generated for this value in this study
		if (!generatedIdentifierResult[0]) {
			res.status(200).send(false);
			return;
		}

		// Check if the generated ID belongs to the config of the requested entity
		if (generatedIdentifierResult[0].configId !== idConfig.id) {
			res.status(200).send(false);
			return;
		}

		res.status(200).send(true);
		return;
	} catch (exception) {
		next(exception);
	}
});

const getCategoryById = validateRequest(
	lyricProvider.utils.schema.dataGetByCategoryRequestSchema,
	async (req, res, next) => {
		try {
			const db = getDbInstance();
			const studySvc = studyService(db);

			// request params
			const categoryIdOrAlias = req.params.categoryId;
			const page = parseInt(String(req.query.page)) || defaultPage;
			const pageSize = parseInt(String(req.query.pageSize)) || defaultPageSize;
			const view = convertToViewType(req.query.view) || defaultView;
			const user = req.user;

			const category = await lyricProvider.services.category.getDetails(categoryIdOrAlias);

			if (!category) {
				throw new lyricProvider.utils.errors.NotFound(`No Category with ID or Alias - ${categoryIdOrAlias} found.`);
			}

			const studiesByCategory = await studySvc.getStudiesByCategoryId(category.id);
			const studyByCategory = studiesByCategory[0];

			if (!studyByCategory) {
				throw new lyricProvider.utils.errors.NotFound(`No Study found with categoryId "${category.id}".`);
			}

			const hasReadAccess = hasAllowedAccess(studyByCategory.study_id, 'READ', user) || isAuthorizedService(req.auth);
			if (!hasReadAccess) {
				throw new lyricProvider.utils.errors.Forbidden(
					'User is not authorized to read submitted data for this organization',
				);
			}

			const hasWriteAccess = hasAllowedAccess(studyByCategory.study_id, 'WRITE', user);
			const restrict = shouldRestrictStudyData(hasReadAccess, hasWriteAccess);

			const schemas = restrict ? await getActiveDictionarySchemas(category.id) : [];
			const requestedEntityNames = asArray(req.query.entityName || []);
			const entityName = restrict
				? excludeRestrictedEntityNames(
						schemas.map((schema) => schema.name),
						requestedEntityNames,
					)
				: requestedEntityNames;

			if (restrict && entityName.length === 0) {
				return res.status(200).send({
					pagination: { currentPage: page, pageSize, totalPages: 0, totalRecords: 0 },
					records: [],
				} satisfies SubmittedDataPaginatedResponse);
			}

			// Send submission data, organized by entity.
			const submitResult = await lyricProvider.services.submittedData.getSubmittedDataByCategory(
				category.id,
				{ page, pageSize },
				{ entityName, view, organizations: [studyByCategory.study_id] },
			);

			// Reform lyric response to include internal ID's generated by the IIM, and strip
			// restricted entities/fields if this study's data is restricted for this user.
			const formattedResult = await sanitizeAndStripRestricted(submitResult.result, restrict);

			const responsePaginated: SubmittedDataPaginatedResponse = {
				pagination: {
					currentPage: page,
					pageSize: pageSize,
					totalPages: Math.ceil(submitResult.metadata.totalRecords / pageSize),
					totalRecords: submitResult.metadata.totalRecords,
				},
				records: formattedResult,
			};

			return res.status(200).send(responsePaginated);
		} catch (error) {
			next(error);
		}
	},
);

const getCategoryBySystemId = validateRequest(
	lyricProvider.utils.schema.DataGetBySystemIdRequestSchema,
	async (req, res, next) => {
		try {
			const db = getDbInstance();
			const studySvc = studyService(db);

			// request params
			const categoryIdOrAlias = req.params.categoryId;
			const systemId = req.params.systemId;
			const view = convertToViewType(String(req.query.view)) || defaultView;
			const user = req.user;

			const category = await lyricProvider.services.category.getDetails(categoryIdOrAlias);
			if (!category) {
				throw new lyricProvider.utils.errors.NotFound(`No Category with ID or Alias - ${categoryIdOrAlias} found.`);
			}
			const studiesByCategory = await studySvc.getStudiesByCategoryId(category.id);
			const studyByCategory = studiesByCategory[0];

			if (!studyByCategory) {
				throw new lyricProvider.utils.errors.NotFound(`No Study found with categoryId "${category.id}".`);
			}

			const hasReadAccess = hasAllowedAccess(studyByCategory.study_id, 'READ', user) || isAuthorizedService(req.auth);
			if (!hasReadAccess) {
				throw new lyricProvider.utils.errors.Forbidden(
					'User is not authorized to read submitted data for this organization',
				);
			}

			// Send submission data, organized by entity.
			const submitResult = await lyricProvider.services.submittedData.getSubmittedDataBySystemId(
				category.id,
				systemId,
				{
					view,
				},
			);

			if (!submitResult.result) {
				res.status(404).send(submitResult.metadata.errorMessage);
				return;
			}

			const hasWriteAccess = hasAllowedAccess(studyByCategory.study_id, 'WRITE', user);
			const restrict = shouldRestrictStudyData(hasReadAccess, hasWriteAccess);

			// getSubmittedDataBySystemId has no entity-name filter to apply before the read, since
			// it fetches a single record by its system ID. Deny after the fact rather than leak it;
			// respond the same way as "not found" above so restricted entities aren't distinguishable
			// from missing ones.
			if (restrict && isRestrictedEntityName(submitResult.result.entityName)) {
				res.status(404).send(submitResult.metadata.errorMessage);
				return;
			}

			// Reform lyric response to include internal ID's generated by the IIM, and strip
			// restricted entities/fields if this study's data is restricted for this user.
			const formattedResult = await sanitizeAndStripRestricted([submitResult.result], restrict);

			return res.status(200).send(formattedResult[0]);
		} catch (error) {
			next(error);
		}
	},
);

const getCategoryByOrganization = validateRequest(
	lyricProvider.utils.schema.dataGetByOrganizationRequestSchema,
	async (req, res, next) => {
		try {
			const db = getDbInstance();
			const studySvc = studyService(db);

			// request parameters
			const categoryIdOrAlias = req.params.categoryId;
			const organization = req.params.organization;
			const page = parseInt(String(req.query.page)) || defaultPage;
			const pageSize = parseInt(String(req.query.pageSize)) || defaultPageSize;
			const view = convertToViewType(String(req.query.view)) || defaultView;
			const user = req.user;

			const category = await lyricProvider.services.category.getDetails(categoryIdOrAlias);
			if (!category) {
				throw new lyricProvider.utils.errors.NotFound(`No Category with ID or Alias - ${categoryIdOrAlias} found.`);
			}

			const studiesByCategory = await studySvc.getStudiesByCategoryId(category.id);
			const studyByCategory = studiesByCategory[0];

			if (!studyByCategory) {
				throw new lyricProvider.utils.errors.NotFound(`No Study found with categoryId "${category.id}".`);
			}

			if (studyByCategory.study_id !== organization) {
				throw new lyricProvider.utils.errors.BadRequest(
					`The provided organization '${organization}' is not associated with categoryId '${category.id}'. Please verify that you are using the correct categoryId for the organization `,
				);
			}

			const hasReadAccess = hasAllowedAccess(organization, 'READ', user) || isAuthorizedService(req.auth);
			if (!hasReadAccess) {
				throw new lyricProvider.utils.errors.Forbidden(
					'User is not authorized to read submitted data for this organization',
				);
			}

			const hasWriteAccess = hasAllowedAccess(organization, 'WRITE', user);
			const restrict = shouldRestrictStudyData(hasReadAccess, hasWriteAccess);

			const schemas = restrict ? await getActiveDictionarySchemas(category.id) : [];
			const requestedEntityNames = asArray(req.query.entityName || []);
			const entityName = restrict
				? excludeRestrictedEntityNames(
						schemas.map((schema) => schema.name),
						requestedEntityNames,
					)
				: requestedEntityNames;

			if (restrict && entityName.length === 0) {
				return res.status(200).send({
					pagination: { currentPage: page, pageSize, totalPages: 0, totalRecords: 0 },
					records: [],
				} satisfies SubmittedDataPaginatedResponse);
			}

			// Send submission data, organized by entity.
			const submitResult = await lyricProvider.services.submittedData.getSubmittedDataByOrganization(
				category.id,
				organization,
				{
					page,
					pageSize,
				},
				{ entityName, view },
			);

			if (!submitResult.result) {
				res.status(404).send(submitResult.metadata.errorMessage);
				return;
			}

			// Reform lyric response to include internal ID's generated by the IIM, and strip
			// restricted entities/fields if this study's data is restricted for this user.
			const formattedResult = await sanitizeAndStripRestricted(submitResult.result, restrict);

			const responsePaginated: SubmittedDataPaginatedResponse = {
				pagination: {
					currentPage: page,
					pageSize: pageSize,
					totalPages: Math.ceil(submitResult.metadata.totalRecords / pageSize),
					totalRecords: submitResult.metadata.totalRecords,
				},
				records: formattedResult,
			};

			return res.status(200).send(responsePaginated);
		} catch (error) {
			next(error);
		}
	},
);

const getSubmittedDataByQuery = validateRequest(
	lyricProvider.utils.schema.dataGetByQueryRequestSchema,
	async (req, res, next) => {
		try {
			const db = getDbInstance();
			const studySvc = studyService(db);

			// request parameters
			const categoryIdOrAlias = req.params.categoryId;
			const organization = req.params.organization;
			const sqon = lyricProvider.utils.convertSqonToQuery.parseSQON(req.body);
			const page = parseInt(String(req.query.page)) || defaultPage;
			const pageSize = parseInt(String(req.query.pageSize)) || defaultPageSize;
			const view = convertToViewType(String(req.query.view)) || defaultView;
			const user = req.user;

			const category = await lyricProvider.services.category.getDetails(categoryIdOrAlias);
			if (!category) {
				throw new lyricProvider.utils.errors.NotFound(`No Category with ID or Alias - ${categoryIdOrAlias} found.`);
			}

			const studiesByCategory = await studySvc.getStudiesByCategoryId(category.id);
			const studyByCategory = studiesByCategory[0];

			if (!studyByCategory) {
				throw new lyricProvider.utils.errors.NotFound(`No Study found with categoryId "${category.id}".`);
			}

			if (studyByCategory.study_id !== organization) {
				throw new lyricProvider.utils.errors.BadRequest(
					`The provided organization '${organization}' is not associated with categoryId '${category.id}'. Please verify that you are using the correct categoryId for the organization `,
				);
			}

			const hasReadAccess = hasAllowedAccess(organization, 'READ', user) || isAuthorizedService(req.auth);
			if (!hasReadAccess) {
				throw new lyricProvider.utils.errors.Forbidden(
					'User is not authorized to read submitted data for this organization',
				);
			}

			const hasWriteAccess = hasAllowedAccess(organization, 'WRITE', user);
			const restrict = shouldRestrictStudyData(hasReadAccess, hasWriteAccess);

			const schemas = restrict ? await getActiveDictionarySchemas(category.id) : [];
			const iimConfigs = await iimService(db).getAllIIMConfigs();
			const restrictedFieldNames = getRestrictedFieldNames(iimConfigs);

			// A filter on a restricted field would let a user find out the restricted values by what a query
			// matches, even though the field is removed from the response, so reject it instead of ignoring it
			const restrictedFilterFields = restrict ? findRestrictedFilterFields(sqon, schemas, restrictedFieldNames) : [];
			if (restrictedFilterFields.length > 0) {
				throw new lyricProvider.utils.errors.BadRequest(
					`Users with READ access only can't filter by: ${restrictedFilterFields.join(', ')}`,
				);
			}

			const requestedEntityNames = asArray(req.query.entityName || []);
			const entityName = restrict
				? excludeRestrictedEntityNames(
						schemas.map((schema) => schema.name),
						requestedEntityNames,
					)
				: requestedEntityNames;

			if (restrict && entityName.length === 0) {
				return res.status(200).send({
					pagination: { currentPage: page, pageSize, totalPages: 0, totalRecords: 0 },
					records: [],
				} satisfies SubmittedDataPaginatedResponse);
			}

			// Send submission data, organized by entity.
			const submitResult = await lyricProvider.services.submittedData.getSubmittedDataByOrganization(
				category.id,
				organization,
				{
					page,
					pageSize,
				},
				{ sqon, entityName, view },
			);

			// Reform lyric response to include internal ID's generated by the IIM, and strip
			// restricted entities/fields if this study's data is restricted for this user.
			const formattedResult = await sanitizeAndStripRestricted(submitResult.result, restrict, iimConfigs);

			const responsePaginated: SubmittedDataPaginatedResponse = {
				pagination: {
					currentPage: page,
					pageSize: pageSize,
					totalPages: Math.ceil(submitResult.metadata.totalRecords / pageSize),
					totalRecords: submitResult.metadata.totalRecords,
				},
				records: formattedResult,
			};

			return res.status(200).send(responsePaginated);
		} catch (error) {
			next(error);
		}
	},
);

const getSubmittedDataStream = validateRequest(
	lyricProvider.utils.schema.dataGetByCategoryRequestSchema,
	async (req, res, next) => {
		try {
			const categoryIdOrAlias = req.params.categoryId;
			const entityName = asArray(req.query.entityName || []);
			const view = convertToViewType(String(req.query.view)) || defaultView;

			const category = await lyricProvider.services.category.getDetails(categoryIdOrAlias);
			if (!category) {
				throw new lyricProvider.utils.errors.NotFound(`No Category with ID or Alias - ${categoryIdOrAlias} found.`);
			}

			const iimConfigs = await iimService(getDbInstance()).getAllIIMConfigs();

			res.setHeader('Transfer-Encoding', 'chunked');
			res.setHeader('Content-Type', 'application/x-ndjson');

			for await (const data of lyricProvider.services.submittedData.getSubmittedDataByCategoryStream(category.id, {
				view,
				entityName,
			})) {
				// Reform lyric response to include internal ID's generated by the IIM
				const result = await SanitizeLyricIdsWithInternal([data], iimConfigs);

				res.write(JSON.stringify(result[0]) + '\n');
			}

			return res.end();
		} catch (error) {
			next(error);
		}
	},
);

/**
 *	Function that takes in lyric SubmittedDataResponse[] and applies the transformer to all its array values
 * @param iimConfigs The ID manager config rows, whose `fieldName`s determine which fields get an internal ID
 * @returns SubmittedDataResponse replacing "data" with the sanitized sensitive fields with `internalId`
 */
const SanitizeLyricIdsWithInternal = async (
	submittedResult: SubmittedDataResponse[],
	iimConfigs: ReadonlyArray<IDGenerationConfigRecord>,
): Promise<SubmittedDataResponse[]> => {
	const db = getDbInstance();
	const iimRepo = iimService(db);
	const configsByFieldName = new Map(iimConfigs.map((config) => [config.fieldName, config]));

	const formatSubmittedResult = submittedResult.map(async (result) => {
		// Records nested in a compound view belong to the same study as the top-level record, so the top-level
		// organization scopes the hash of every configured field in the record
		return {
			...result,
			data: await TransformerFunction(result.data, result.organization, configsByFieldName, iimRepo),
		};
	});

	return Promise.all(formatSubmittedResult);
};

/**
 *	Recursive function that takes in DataRecordNested and adds the generated internal id's of entities determined from the the IIM config that was generated from the IIM service
 * @param dataRecord
 * @param studyId Study ID of the record, which scopes the hash of every configured field
 * @param configsByFieldName ID configs keyed by the field name whose value has a generated ID
 * @param iimRepo iim service to query for internalId's
 * @returns Mutated Promise of DataRecordNested with field `internalId` injected with original entities
 */
const TransformerFunction = async (
	dataRecord: DataRecordNested,
	studyId: string,
	configsByFieldName: ReadonlyMap<string, IDGenerationConfigRecord>,
	iimRepo: ReturnType<typeof iimService>,
): Promise<DataRecordNested> => {
	const processInternalValue = async (dataRecordValue: DataRecordNested): Promise<DataRecordNested> => {
		// The first call will always be DataRecordNested object
		// the conditions in the Object.entries loop will check if other key/value pairs are isDataRecordValue or an DataRecordNested[] before recursive call
		const result: DataRecordNested = {};

		for (const [key, currentValue] of Object.entries(dataRecordValue)) {
			// if current key of dataRecordValue is a key that has a generated ID, then start internal id inject logic
			const idConfig = configsByFieldName.get(key);
			if (idConfig) {
				// The hash uses the entity of the field's config, not of the record holding it, so a copy of a
				// submitter ID in another entity (e.g. `submitter_participant_id` in a specimen) resolves to the ID
				// of the entity it refers to
				const hashedFieldName = generateEntityHash(
					{ entityName: idConfig.entityName, studyId, value: `${currentValue}` },
					env.ID_MANAGER_SECRET,
				);
				const generatedIdResult = await iimRepo.getIDByHash(hashedFieldName);
				const generatedIdRecord = generatedIdResult[0];

				// A row generated for another config is not the ID of this field, so nothing is added for it
				if (generatedIdRecord && generatedIdRecord.configId === idConfig.id && idConfig.internalId) {
					result[idConfig.internalId] = generatedIdRecord.generatedId; // Add PCGL internal id
					result[key] = currentValue; // Persist original id
					continue;
				}
			}

			// check if its a dataRecordValue, if yes, then just define result to current key/value
			if (isDataRecordValue(currentValue)) {
				result[key] = currentValue;
				continue;
			}

			// If its an array, then there is possible more objects to search for sensitive data, recursive call
			if (Array.isArray(currentValue)) {
				result[key] = (await Promise.all(currentValue.map(processInternalValue))).flat();
				continue;
			}

			// This means the object dataRecordValue has another object nested, apply another recursive call
			result[key] = await processInternalValue(currentValue);
		}

		return result;
	};

	return await processInternalValue(dataRecord);
};

export default {
	getDataIdExists,
	getCategoryById,
	getCategoryBySystemId,
	getCategoryByOrganization,
	getSubmittedDataByQuery,
	getSubmittedDataStream,
};
