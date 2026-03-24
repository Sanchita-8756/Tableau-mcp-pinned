import { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { Err, Ok } from 'ts-results-es';

import { useRestApi } from '../restApiInstance.js';
import { GraphQLResponse } from '../sdks/tableau/apis/metadataApi.js';
import { Server } from '../server.js';
import { getVizqlDataServiceDisabledError } from './getVizqlDataServiceDisabledError.js';
import { resourceAccessChecker } from './resourceAccessChecker.js';
import { Tool } from './tool.js';
import {
  combineFields,
  FieldsResult,
  simplifyReadMetadataResult,
} from './getDatasourceMetadata/datasourceMetadataUtils.js';
import { getGraphqlQuery, GetDatasourceMetadataError } from './getDatasourceMetadata/getDatasourceMetadata.js';

const paramsSchema = {};

export const getListFieldsFixedTool = (server: Server): Tool<typeof paramsSchema> => {
  const listFieldsFixedTool = new Tool({
    server,
    name: 'list-fields-fixed',
    description: `
    This tool retrieves field metadata for a pre-configured (pinned) datasource by taking the basic, high level, metadata results from Tableau's VizQL Data Service and enriches them with additional context provided by Tableau's Metadata API.
    This tool uses the datasource LUID configured in the FIXED_DATASOURCE_LUID environment variable.
    The fields provided by this tool will contain properties such as name and dataType, but may also expose richer context such as descriptions, dataCategories, roles, etc.
    This tool should be used for getting the metadata to ground the use of a tool that queries Tableau published data sources.
    `,
    paramsSchema,
    annotations: {
      title: 'List Fields (Fixed)',
      readOnlyHint: true,
      openWorldHint: false,
    },
    callback: async (_args, extra): Promise<CallToolResult> => {
      const { config, requestId } = extra;
      const datasourceLuid = config.fixedDatasourceLuid;

      return await listFieldsFixedTool.logAndExecute<
        FieldsResult,
        GetDatasourceMetadataError
      >({
        extra,
        args: undefined,
        callback: async () => {
          if (!datasourceLuid) {
            return new Err({
              type: 'datasource-not-allowed',
              message: 'FIXED_DATASOURCE_LUID is not configured.',
            } as GetDatasourceMetadataError);
          }

          const configWithOverrides = await extra.getConfigWithOverrides();
          const isDatasourceAllowedResult = await resourceAccessChecker.isDatasourceAllowed({
            datasourceLuid,
            extra,
          });

          if (!isDatasourceAllowedResult.allowed) {
            return new Err({
              type: 'datasource-not-allowed',
              message: isDatasourceAllowedResult.message,
            } as GetDatasourceMetadataError);
          }

          const query = getGraphqlQuery(datasourceLuid);

          return await useRestApi({
            ...extra,
            jwtScopes: ['tableau:content:read', 'tableau:viz_data_service:read'],
            callback: async (restApi) => {
              // Fetching metadata from VizQL Data Service API.
              const readMetadataResult = await restApi.vizqlDataServiceMethods.readMetadata({
                datasource: {
                  datasourceLuid,
                },
              });

              if (readMetadataResult.isErr()) {
                return Err({ type: 'feature-disabled' } as GetDatasourceMetadataError);
              }

              if (configWithOverrides.disableMetadataApiRequests) {
                // Exit early since requests to the Tableau Metadata API are disabled.
                return Ok(simplifyReadMetadataResult(readMetadataResult.value));
              }

              let listFieldsResult: GraphQLResponse;

              try {
                // Fetching metadata from Tableau Metadata API.
                // Using try-catch here since requests could fail if the service is not enabled.
                listFieldsResult = await restApi.metadataMethods.graphql(query);
              } catch {
                return Ok(simplifyReadMetadataResult(readMetadataResult.value));
              }

              // Combine the results from the VizQL Data Service API and the Tableau Metadata API.
              return Ok(combineFields(readMetadataResult.value, listFieldsResult));
            },
          });
        },
        constrainSuccessResult: (fields) => {
          return {
            type: 'success',
            result: fields,
          };
        },
        getErrorText: (error: GetDatasourceMetadataError) => {
          switch (error.type) {
            case 'feature-disabled':
              return getVizqlDataServiceDisabledError();
            case 'datasource-not-allowed':
              return error.message;
          }
        },
      });
    },
  });

  return listFieldsFixedTool;
};
