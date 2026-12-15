import { LinearClient, LinearError, LinearErrorType } from '@linear/sdk';
import type { LinearDocumentProject, LinearDocumentTargetKind } from '@openscrum/shared';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/client.ts';
import { trackerConnections } from '../db/schema.ts';
import { fail } from '../http.ts';
import { connectedTracker } from '../trackers/index.ts';
import { linearAccess, type LinearAccess } from '../trackers/linear.ts';
import type { PublisherCheck, SummaryPublisherAdapter } from './publisher.ts';

export type LinearDocumentsAccess = LinearAccess & {
  workspace: string;
};

const RECONNECT =
  'Linear was connected without write access. An owner or admin needs to connect Linear again with write access to publish Linear Documents.';
const REJECTED =
  'Linear no longer accepts the saved connection. An owner or admin needs to connect Linear again.';

const isUuid = (value: string) => z.uuid().safeParse(value).success;

const projectsQuery = `
  query linearDocumentProjects {
    projects(first: 100) {
      nodes {
        id
        name
        state
      }
    }
  }
`;

const documentMetaQuery = `
  query linearDocumentMeta($id: String!) {
    document(id: $id) {
      id
      url
      trashed
      archivedAt
    }
  }
`;

const notFoundError = (error: unknown) =>
  error instanceof LinearError && /not found/i.test(error.message);

function clientFor(access: LinearAccess) {
  return new LinearClient({
    ...(access.oauth ? { accessToken: access.token } : { apiKey: access.token }),
    signal: AbortSignal.timeout(15_000),
    redirect: 'error',
  });
}

async function linearCall<Result>(
  access: LinearAccess,
  request: (client: LinearClient) => Promise<Result>,
  notFound = 'That document or project is no longer in Linear.',
): Promise<Result> {
  const client = clientFor(access);
  try {
    return await request(client);
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') {
      fail(502, 'Could not reach Linear.');
    }
    if (error instanceof LinearError) {
      if (error.type === LinearErrorType.AuthenticationError) fail(409, REJECTED);
      if (error.type === LinearErrorType.Forbidden) {
        fail(403, 'The Linear connection does not have permission to create or update documents. Connect Linear with write access.');
      }
      if (notFoundError(error)) fail(404, notFound);
      if (error.type === LinearErrorType.InvalidInput) {
        const detail = error.message && error.message.length < 300 ? `: ${error.message}` : '.';
        fail(400, `Linear did not accept the document${detail}`);
      }
      if (error.type === LinearErrorType.NetworkError) fail(502, 'Could not reach Linear.');
      fail(502, `Linear returned an error${error.status ? ` (${error.status})` : ''}.`);
    }
    throw error;
  }
}

/**
 * Resolves whether the organisation can publish Linear Documents through its
 * existing Linear tracker connection. OAuth connections require the `write`
 * scope (which covers Linear Document mutations).
 */
export async function linearDocumentsFor(organizationId: string): Promise<PublisherCheck<LinearDocumentsAccess>> {
  const [connection] = await db
    .select({
      label: trackerConnections.label,
      method: trackerConnections.method,
      oauthWrite: trackerConnections.oauthWrite,
    })
    .from(trackerConnections)
    .where(and(eq(trackerConnections.organizationId, organizationId), eq(trackerConnections.provider, 'linear')));
  if (!connection) return { state: 'unavailable' };
  if (connection.method === 'oauth' && !connection.oauthWrite) {
    return { state: 'reconnect', message: RECONNECT };
  }

  let access: LinearAccess | undefined;
  try {
    const tracker = await connectedTracker(organizationId, 'linear');
    access = tracker && linearAccess(tracker);
  } catch (error) {
    if ((error as { statusCode?: number }).statusCode === 409) {
      return { state: 'reconnect', message: REJECTED };
    }
    throw error;
  }
  if (!access) return { state: 'unavailable' };

  return {
    state: 'ready',
    access: { ...access, workspace: connection.label },
  };
}

/** Lists Linear projects in the connected workspace that a document can be attached to. */
export async function listLinearProjects(access: LinearAccess): Promise<LinearDocumentProject[]> {
  const nodes = await linearCall(access, async (client) => {
    const { data } = await client.client.rawRequest<
      { projects: { nodes: { id: string; name: string; state?: string | null }[] } },
      Record<string, never>
    >(projectsQuery, {});
    return data?.projects.nodes ?? [];
  });
  return nodes
    .filter((project) => project.id && project.name && project.state !== 'canceled')
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(({ id, name }) => ({ id, name }));
}

async function activeLinearDocument(access: LinearAccess, documentId: string) {
  try {
    const client = clientFor(access);
    const { data } = await client.client.rawRequest<
      { document: { id: string; url: string; trashed?: boolean | null; archivedAt?: string | null } | null },
      { id: string }
    >(documentMetaQuery, { id: documentId });
    const doc = data?.document;
    if (!doc || doc.trashed || doc.archivedAt) return undefined;
    return doc;
  } catch (error) {
    if (notFoundError(error)) return undefined;
    return linearCall(access, () => Promise.reject(error));
  }
}

export const linearDocumentsAdapter: SummaryPublisherAdapter<
  'linear',
  LinearDocumentsAccess,
  LinearDocumentTargetKind
> = {
  provider: 'linear',
  checkReady: linearDocumentsFor,

  async exists(access, externalId) {
    if (!isUuid(externalId)) return false;
    return Boolean(await activeLinearDocument(access, externalId));
  },

  resolveCreateTarget(requested, fallback) {
    const targetType = requested.targetType ?? fallback?.targetType ?? 'workspace';
    const targetId =
      requested.targetType !== undefined
        ? (requested.targetId ?? null)
        : (fallback?.targetId ?? null);

    if (targetType === 'project') {
      if (!targetId || !isUuid(targetId)) fail(400, 'Choose a valid Linear project.');
      return { targetType: 'project', targetId };
    }
    return { targetType: 'workspace', targetId: null };
  },

  async create(access, { title, markdown, targetType, targetId }) {
    if (targetType === 'project' && (!targetId || !isUuid(targetId))) {
      fail(400, 'Choose a valid Linear project.');
    }
    return linearCall(
      access,
      async (client) => {
        const created = await client.createDocument({
          title,
          content: markdown,
          ...(targetType === 'project' && targetId ? { projectId: targetId } : {}),
        });
        if (!created.success) fail(502, 'Linear did not create the document.');
        const docId =
          (created as unknown as { documentId?: string }).documentId ??
          (await created.document)?.id;
        if (!docId) fail(502, 'Linear did not create the document.');
        const { data } = await client.client.rawRequest<
          { document: { id: string; url: string } | null },
          { id: string }
        >(documentMetaQuery, { id: docId });
        if (!data?.document) fail(502, 'Linear did not return the created document.');
        return {
          externalId: data.document.id,
          url: data.document.url,
          targetType,
          targetId: targetType === 'project' ? targetId : null,
        };
      },
      'That project is no longer in Linear.',
    );
  },

  async update(access, { externalId, title, markdown }) {
    return linearCall(
      access,
      async (client) => {
        const updated = await client.updateDocument(externalId, {
          title,
          content: markdown,
        });
        if (!updated.success) fail(502, 'Linear did not update the document.');
        const { data } = await client.client.rawRequest<
          { document: { id: string; url: string } | null },
          { id: string }
        >(documentMetaQuery, { id: externalId });
        if (!data?.document) fail(404, 'That document is no longer in Linear.');
        return {
          externalId: data.document.id,
          url: data.document.url,
        };
      },
      'That document is no longer in Linear.',
    );
  },
};
