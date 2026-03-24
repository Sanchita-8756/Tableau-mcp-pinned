import { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { ZodiosError } from '@zodios/core';
import { Err } from 'ts-results-es';
import { z } from 'zod';

import { useRestApi } from '../../restApiInstance.js';
import {
  Datasource,
  QueryOutput,
  querySchema,
} from '../../sdks/tableau/apis/vizqlDataServiceApi.js';
import { Server } from '../../server.js';
import { TableauAuthInfo } from '../../server/oauth/schemas.js';
import { getVizqlDataServiceDisabledError } from '../getVizqlDataServiceDisabledError.js';
import { resourceAccessChecker } from '../resourceAccessChecker.js';
import { Tool } from '../tool.js';
import { getDatasourceCredentials } from './datasourceCredentials.js';
import { handleQueryDatasourceError } from './queryDatasourceErrorHandler.js';
import { validateQuery } from './queryDatasourceValidator.js';
import { validateFilterValues } from './validators/validateFilterValues.js';
import { validateQueryAgainstDatasourceMetadata } from './validators/validateQueryAgainstDatasourceMetadata.js';
import { QueryDatasourceError } from './queryDatasource.js';

const paramsSchema = {
  query: querySchema.passthrough(),
  limit: z.number().int().min(1).optional(),
};

export const getQueryDatasourceFixedTool = (
  server: Server,
  authInfo?: TableauAuthInfo,
): Tool<typeof paramsSchema> => {
  const queryDatasourceFixedTool = new Tool({
    server,
    name: 'query-datasource-fixed',
    description: 'Run a Tableau VizQL query against the PRE-CONFIGURED (pinned) datasource.',
    paramsSchema,
    annotations: {
      title: 'Query Datasource (Fixed)',
      readOnlyHint: true,
      openWorldHint: false,
    },
    argsValidator: () => {
      // Logic handled in callback for better error recovery and LLM resiliency.
    },
    callback: async (args, extra): Promise<CallToolResult> => {
      const { config, requestId, getConfigWithOverrides } = extra;
      const datasourceLuid = config.fixedDatasourceLuid;

      let { query, limit } = args;

      // Normalization: if the LLM put 'limit' inside the 'query' object, move it to the top level.
      if (query && typeof query === 'object' && 'limit' in query) {
        if (limit === undefined) {
          limit = (query as any).limit;
        }
        delete (query as any).limit;
      }

      return await queryDatasourceFixedTool.logAndExecute<QueryOutput, QueryDatasourceError>({
        extra,
        args: { query, limit } as any,
        callback: async () => {
          if (!datasourceLuid) {
            return new Err({
              type: 'datasource-not-allowed',
              message: 'FIXED_DATASOURCE_LUID is not configured.',
            } as QueryDatasourceError);
          }

          const configWithOverrides = await getConfigWithOverrides();
          const isDatasourceAllowedResult = await resourceAccessChecker.isDatasourceAllowed({
            datasourceLuid,
            extra,
          });

          if (!isDatasourceAllowedResult.allowed) {
            return new Err({
              type: 'datasource-not-allowed',
              message: isDatasourceAllowedResult.message,
            } as QueryDatasourceError);
          }

          const datasource: Datasource = { datasourceLuid };
          const maxResultLimit = configWithOverrides.getMaxResultLimit(queryDatasourceFixedTool.name);
          const rowLimit = maxResultLimit
            ? Math.min(maxResultLimit, limit ?? Number.MAX_SAFE_INTEGER)
            : limit;

          const options = {
            returnFormat: 'OBJECTS',
            debug: true,
            disaggregate: false,
          } as const;

          const credentials = getDatasourceCredentials(datasourceLuid);
          if (credentials) {
            datasource.connections = credentials;
          }

          const queryRequest = {
            datasource,
            query,
            options,
          };

          return await useRestApi({
            ...extra,
            jwtScopes: ['tableau:viz_data_service:read'],
            callback: async (restApi) => {
              if (!configWithOverrides.disableQueryDatasourceValidationRequests) {
                // Validate query against metadata
                const metadataValidationResult = await validateQueryAgainstDatasourceMetadata(
                  query,
                  restApi.vizqlDataServiceMethods,
                  datasource,
                );

                if (metadataValidationResult.isErr()) {
                  const errors = metadataValidationResult.error;
                  const errorMessage = errors.map((error) => error.message).join('\n\n');
                  return new Err({
                    type: 'query-validation',
                    message: errorMessage,
                  } as QueryDatasourceError);
                }

                // Validate filters values for SET and MATCH filters
                const filterValidationResult = await validateFilterValues(
                  server,
                  query,
                  restApi.vizqlDataServiceMethods,
                  datasource,
                );

                if (filterValidationResult.isErr()) {
                  const errors = filterValidationResult.error;
                  const errorMessage = errors.map((error) => error.message).join(', ');
                  return new Err({
                    type: 'query-validation',
                    message: errorMessage,
                  } as QueryDatasourceError);
                }
              }

              const result = await restApi.vizqlDataServiceMethods.queryDatasource(queryRequest);
              if (result.isErr()) {
                return new Err(
                  result.error instanceof ZodiosError
                    ? result.error
                    : result.error === 'feature-disabled'
                      ? ({ type: 'feature-disabled' } as QueryDatasourceError)
                      : ({
                          type: 'tableau-error',
                          error: result.error,
                        } as QueryDatasourceError),
                );
              }

              if (rowLimit && result.value.data && result.value.data.length > rowLimit) {
                result.value.data.length = rowLimit;
              }

              return result;
            },
          });
        },
        constrainSuccessResult: (queryOutput) => {
          return {
            type: 'success',
            result: queryOutput,
          };
        },
        getErrorText: (error: QueryDatasourceError) => {
          switch (error.type) {
            case 'feature-disabled':
              return getVizqlDataServiceDisabledError();
            case 'datasource-not-allowed':
              return error.message;
            case 'query-validation':
              return JSON.stringify({
                requestId,
                errorType: 'validation',
                message: error.message,
              });
            case 'tableau-error':
              return JSON.stringify({
                requestId,
                ...handleQueryDatasourceError(error.error),
              });
          }
        },
      });
    },
  });

  return queryDatasourceFixedTool;
};
