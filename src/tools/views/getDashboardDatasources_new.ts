import { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { Err, Ok } from 'ts-results-es';
import { z } from 'zod';

import { useRestApi } from '../../restApiInstance.js';
import { Server } from '../../server.js';
import { resourceAccessChecker } from '../resourceAccessChecker.js';
import { Tool } from '../tool.js';

const paramsSchema = {
  dashboardId: z.string().describe('The LUID of the Tableau dashboard or view.'),
};

export type GetDashboardDatasourcesError = {
  type: 'view-not-allowed' | 'tableau-error';
  message: string;
};

export const getGetDashboardDatasourcesTool = (server: Server): Tool<typeof paramsSchema> => {
  const getDashboardDatasourcesTool = new Tool({
    server,
    name: 'get-dashboard-datasources',
    description: `
    Given a Tableau dashboard or view LUID (dashboardId), this tool returns all datasources associated with that dashboard.
    This includes both published (upstream) and embedded datasources.
    Use this tool to identify the correct datasource LUID to use for subsequent queries.
    `,
    paramsSchema,
    annotations: {
      title: 'Get Dashboard Datasources',
      readOnlyHint: true,
      openWorldHint: false,
    },
    callback: async ({ dashboardId }, extra): Promise<CallToolResult> => {
      console.log(`[get-dashboard-datasources] Received request for dashboardId: ${dashboardId}`);

      return await getDashboardDatasourcesTool.logAndExecute<
        { datasources: Array<{ id: string; name: string }> },
        GetDashboardDatasourcesError
      >({
        extra,
        args: { dashboardId },
        callback: async () => {
          // 1. Check if the view is allowed based on the server configuration
          const isViewAllowedResult = await resourceAccessChecker.isViewAllowed({
            viewId: dashboardId,
            extra,
          });

          if (!isViewAllowedResult.allowed) {
            return new Err({
              type: 'view-not-allowed',
              message: isViewAllowedResult.message,
            });
          }

          return new Ok(
            await useRestApi({
              ...extra,
              jwtScopes: ['tableau:content:read'],
              callback: async (restApi) => {
                try {
                  // 2. Fetch the view details to get the associated workbook ID
                  const view = await restApi.viewsMethods.getView({
                    viewId: dashboardId,
                    siteId: restApi.siteId,
                  });

                  const workbookId = view.workbook?.id;
                  if (!workbookId) {
                    console.log(`[get-dashboard-datasources] No workbook found for dashboard ${dashboardId}`);
                    return { datasources: [] };
                  }

                  // 3. Use Metadata API (GraphQL) to fetch all datasources for the workbook
                  // We use a direct call to the underlying client to bypass the restrictive 
                  // default GraphQLResponse schema in the current SDK version.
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
                  if (workbooks.length === 0) {
                    return { datasources: [] };
                  }

                  const workbook = workbooks[0];
                  const upstream = (workbook.upstreamDatasources || []).map((ds: any) => ({
                    id: ds.id,
                    name: ds.name,
                  }));

                  const embedded = (workbook.embeddedDatasources || []).map((ds: any) => ({
                    id: ds.id,
                    name: ds.name,
                  }));

                  const allDatasources = [...upstream, ...embedded];
                  console.log(`[get-dashboard-datasources] Found ${allDatasources.length} datasources for dashboard ${dashboardId}`);
                  
                  return { datasources: allDatasources };
                } catch (error: any) {
                  return {
                    type: 'tableau-error',
                    message: error.message || 'An error occurred while fetching dashboard datasources.',
                  } as any;
                }
              },
            }),
          );
        },
        constrainSuccessResult: (result) => ({ type: 'success', result }),
        getErrorText: (error: GetDashboardDatasourcesError) => error.message,
      });
    },
  });

  return getDashboardDatasourcesTool;
};
