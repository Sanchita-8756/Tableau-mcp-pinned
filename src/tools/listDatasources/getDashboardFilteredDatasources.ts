import { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { Ok, Err } from 'ts-results-es';
import { z } from 'zod';

import { useRestApi } from '../../restApiInstance.js';
import { Server } from '../../server.js';
import { paginate } from '../../utils/paginate.js';
import { resourceAccessChecker } from '../resourceAccessChecker.js';
import { Tool } from '../tool.js';

const paramsSchema = {
  body: z.object({
    dashboardId: z.string().optional().describe('The LUID of the Tableau dashboard or view (optional).'),
    datasourceNames: z.array(z.string()).describe('List of datasource names from frontend to match against.'),
  }).describe('The request body containing filtering parameters.'),
};

export const getDashboardFilteredDatasourcesTool = (
  server: Server,
): Tool<typeof paramsSchema> => {

  const tool = new Tool({
    server,
    name: 'get-dashboard-filtered-datasources',
    description: `Given a list of datasource names and an optional dashboardId (inside the body), this tool returns the matching datasource LUIDs. If dashboardId is provided, it restricts the search to datasources associated with that dashboard for better accuracy.`,
    paramsSchema,
    annotations: {
      title: 'Get Dashboard Filtered Datasources',
      readOnlyHint: true,
      openWorldHint: false,
    },

    callback: async ({ body }, extra): Promise<CallToolResult> => {
      const { dashboardId, datasourceNames } = body;
      console.log(`[get-dashboard-filtered-datasources] Received request for dashboardId: ${dashboardId ?? 'None'}, names: ${datasourceNames.join(', ')}`);

      return await tool.logAndExecute({
        extra,
        args: { body },

        callback: async () => {
          // 1. If dashboardId is provided, check if it's allowed
          if (dashboardId) {
            const isViewAllowedResult = await resourceAccessChecker.isViewAllowed({
              viewId: dashboardId,
              extra,
            });

            if (!isViewAllowedResult.allowed) {
              return new Err({
                type: 'view-not-allowed',
                message: isViewAllowedResult.message,
              } as any);
            }
          }

          const matched = await useRestApi({
            ...extra,
            jwtScopes: ['tableau:content:read'],
            callback: async (restApi) => {
              let datasources: Array<{ id: string; name: string }> = [];

              if (dashboardId) {
                // 2a. Scoped search via GraphQL (Dashboard provided)
                const view = await restApi.viewsMethods.getView({
                  viewId: dashboardId,
                  siteId: restApi.siteId,
                });

                const workbookId = view.workbook?.id;
                if (!workbookId) {
                  console.log(`[get-dashboard-filtered-datasources] No workbook found for dashboard ${dashboardId}`);
                  return [];
                }

                const query = `
                  query getWorkbookDatasources {
                    workbooks(filter: { luid: "${workbookId}" }) {
                      upstreamDatasources {
                        id: luid
                        name
                      }
                      embeddedDatasources {
                        id: luid
                        name
                      }
                    }
                  }
                `;

                const metadataMethods = restApi.metadataMethods as any;
                const response = await metadataMethods._apiClient.post(
                  '/graphql',
                  { query },
                  { ...metadataMethods.authHeader }
                );

                const workbooks = response.data?.data?.workbooks || [];
                if (workbooks.length > 0) {
                  const workbook = workbooks[0];
                  const upstream = (workbook.upstreamDatasources || []).map((ds: any) => ({
                    id: ds.id,
                    name: ds.name,
                  }));
                  const embedded = (workbook.embeddedDatasources || []).map((ds: any) => ({
                    id: ds.id,
                    name: ds.name,
                  }));
                  datasources = [...upstream, ...embedded];
                }
              } else {
                // 2b. Site-wide search (No Dashboard provided)
                const configWithOverrides = await extra.getConfigWithOverrides();
                const maxResultLimit = configWithOverrides.getMaxResultLimit('list-datasources');

                const siteDatasources = await paginate({
                  pageConfig: {
                    limit: maxResultLimit || 1000,
                  },
                  getDataFn: async (pageConfig) => {
                    const { pagination, datasources: data } = await restApi.datasourcesMethods.listDatasources({
                      siteId: restApi.siteId,
                      filter: '',
                      pageSize: pageConfig.pageSize,
                      pageNumber: pageConfig.pageNumber,
                    });
                    return { pagination, data };
                  },
                });

                datasources = siteDatasources.map(ds => ({ id: ds.id, name: ds.name }));
              }

              // 3. Filter the datasources by the provided names (partial case-insensitive match)
              const result: Array<{ id: string; name: string }> = [];
              const seen = new Set();

              for (const frontendName of datasourceNames) {
                const lowerFrontendName = frontendName.toLowerCase();
                for (const ds of datasources) {
                  if (
                    ds.name.toLowerCase().includes(lowerFrontendName) &&
                    !seen.has(ds.id)
                  ) {
                    result.push({
                      id: ds.id,
                      name: ds.name,
                    });
                    seen.add(ds.id);
                  }
                }
              }

              console.log(`[get-dashboard-filtered-datasources] Found ${result.length} matches`);
              return result;
            },
          });

          return new Ok(matched);
        },

        constrainSuccessResult: (result) => ({
          type: 'success',
          result,
        }),

        getErrorText: (err: any) => err.message ?? 'Error filtering datasources',
      });
    },
  });

  return tool;
};
