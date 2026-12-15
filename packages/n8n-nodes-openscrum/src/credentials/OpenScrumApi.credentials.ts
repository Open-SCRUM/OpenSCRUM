import { DEFAULT_OPENSCRUM_URL } from '../client.ts';
import type {
  IAuthenticateGeneric,
  ICredentialTestRequest,
  ICredentialType,
  INodeProperties,
} from '../types.ts';

export class OpenScrumApi implements ICredentialType {
  name = 'openScrumApi';
  displayName = 'OpenSCRUM API';
  documentationUrl = 'https://docs.open-scrum.com/features/integrations';

  properties: INodeProperties[] = [
    {
      displayName: 'OpenSCRUM URL',
      name: 'baseUrl',
      type: 'string',
      default: DEFAULT_OPENSCRUM_URL,
      required: true,
      placeholder: 'https://app.open-scrum.com',
      description:
        'Base URL of your OpenSCRUM instance (defaults to https://app.open-scrum.com; enter your own https:// URL if self-hosted).',
    },
    {
      displayName: 'Personal API Token',
      name: 'apiToken',
      type: 'string',
      typeOptions: { password: true },
      default: '',
      required: true,
      placeholder: 'os_...',
      description:
        'Personal API token created under Account → API tokens in OpenSCRUM. Read-only tokens work for listing and summaries; Read and write tokens are needed to create sessions, add stories, and add action items.',
    },
  ];

  authenticate: IAuthenticateGeneric = {
    type: 'generic',
    properties: {
      headers: {
        Authorization: '=Bearer {{$credentials.apiToken}}',
        Accept: 'application/json',
      },
    },
  };

  // GET /api/planning/sessions works for both Read only and Read and write tokens
  // and for every organisation role (member, admin, owner).
  test: ICredentialTestRequest = {
    request: {
      baseURL: '={{$credentials.baseUrl.replace(/\\/+$/, "")}}',
      url: '/api/planning/sessions',
      method: 'GET',
    },
  };
}
