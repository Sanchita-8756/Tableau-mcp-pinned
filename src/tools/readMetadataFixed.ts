import { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { Ok, Err } from 'ts-results-es';

import { useRestApi } from '../restApiInstance.js';
import { Server } from '../server.js';
import { Tool } from './tool.js';

const paramsSchema = {};

export const getReadMetadataFixedTool = (server: Server): Tool<typeof paramsSchema> => {
  const readMetadataFixedTool = new Tool({
    server,
    name: 'read-metadata-fixed',
    description: `This tool wraps the read-metadata endpoint exposed by Tableau VizQL Data Service for a pre-configured datasource. It returns basic, high-level metadata for the datasource configured in the FIXED_DATASOURCE_LUID environment variable.
    It strictly provides the following:
    {
      "fieldName": "string",
      "fieldCaption": "string",
      "dataType": "INTEGER",
      "defaultAggregation": "SUM",
      "logicalTableId": "string"
    }
    This tool is useful for getting a quick overview of the data source, but it does not provide the rich metadata that the list-fields-fixed tool provides.
    `,
    paramsSchema,
    annotations: {
      title: 'Read Metadata (Fixed)',
      readOnlyHint: true,
      openWorldHint: false,
    },
    callback: async (_args, extra): Promise<CallToolResult> => {
      const { config } = extra;
      const datasourceLuid = config.fixedDatasourceLuid;

      return await readMetadataFixedTool.logAndExecute({
        extra,
        args: undefined,
        callback: async () => {
          if (!datasourceLuid) {
            throw new Error('FIXED_DATASOURCE_LUID is not configured.');
          }

          return new Ok(
            await useRestApi({
              ...extra,
              callback: async (restApi) => {
                return await restApi.vizqlDataServiceMethods.readMetadata({
                  datasource: {
                    datasourceLuid,
                  },
                });
              },
            }),
          );
        },
        constrainSuccessResult: (result) => ({ type: 'success', result }),
      });
    },
  });

  return readMetadataFixedTool;
};
