import { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { Ok } from 'ts-results-es';
import { z } from 'zod';

import { useRestApi } from '../restApiInstance.js';
import { Server } from '../server.js';
import { Tool } from './tool.js';
import { validateDatasourceLuid } from './validateDatasourceLuid.js';
import { getGraphqlQuery } from './getDatasourceMetadata/getDatasourceMetadata.js';

const paramsSchema = {
  datasourceLuid: z.string().nonempty(),
};

export const getListFieldsTool = (server: Server): Tool<typeof paramsSchema> => {
  const listFieldsTool = new Tool({
    server,
    name: 'list-fields',
    description: `
    Fetches rich field metadata (name, description, inherited description, dataType, dataCategory, role, etc.) for the specified datasource via Tableau's Metadata API.
    This Returns a list of field dicts or an error message. In general this tool should be used for getting the metadata to ground the use of the query_datasource tool.
    Note that not all fields, such as Hierarchy fields, can be used with the queryDatasource tool.
    `,
    paramsSchema,
    annotations: {
      title: 'List Fields',
      readOnlyHint: true,
      openWorldHint: false,
    },
    argsValidator: validateDatasourceLuid,
    callback: async ({ datasourceLuid }, extra): Promise<CallToolResult> => {
      const { config, requestId } = extra;
      const query = getGraphqlQuery(datasourceLuid);

      return await listFieldsTool.logAndExecute({
        extra,
        args: { datasourceLuid },
        callback: async () => {
          return new Ok(
            await useRestApi({
              ...extra,
              callback: async (restApi) => {
                return await restApi.metadataMethods.graphql(query);
              },
            }),
          );
        },
        constrainSuccessResult: (result) => ({ type: 'success', result }),
      });
    },
  });

  return listFieldsTool;
};
