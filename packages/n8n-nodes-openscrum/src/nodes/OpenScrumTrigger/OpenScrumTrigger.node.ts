import {
  getHeaderValue,
  OPENSCRUM_WEBHOOK_EVENTS,
  verifyOpenScrumSignature,
  type OpenScrumWebhookEvent,
  type WebhookEnvelope,
} from '../../client.ts';
import type {
  IDataObject,
  INodeType,
  INodeTypeDescription,
  IWebhookFunctions,
  IWebhookResponseData,
} from '../../types.ts';

const EVENT_LABELS: Record<OpenScrumWebhookEvent, { name: string; description: string }> = {
  'meeting.created': {
    name: 'Meeting Created',
    description: 'Triggers when a planning session, retrospective, refinement meeting, health check, or sprint review is started',
  },
  'meeting.archived': {
    name: 'Meeting Archived',
    description: 'Triggers when a meeting is archived',
  },
  'meeting.revealed': {
    name: 'Async Meeting Revealed',
    description: 'Triggers when an async meeting is revealed at its end time or earlier',
  },
  'estimate.agreed': {
    name: 'Estimate Agreed',
    description: 'Triggers when a team saves an agreed estimate for a story in planning poker',
  },
  'action_item.created': {
    name: 'Action Item Created',
    description: 'Triggers when an action item is added in a retrospective, health check, or sprint review',
  },
  'refinement.outcome_recorded': {
    name: 'Refinement Outcome Recorded',
    description: 'Triggers when a story’s outcome (Ready, Needs work, or Split) is recorded in refinement',
  },
};

function formatTriggerPayload(
  envelope: WebhookEnvelope,
  headers: Record<string, string | string[] | undefined>,
  signatureVerified: boolean,
): IDataObject {
  const data = (envelope.data && typeof envelope.data === 'object' ? envelope.data : {}) as IDataObject;
  const meeting = (data.meeting && typeof data.meeting === 'object' ? data.meeting : undefined) as
    | IDataObject
    | undefined;
  const story = (data.story && typeof data.story === 'object' ? data.story : undefined) as
    | IDataObject
    | undefined;
  const actionItem = (data.actionItem && typeof data.actionItem === 'object' ? data.actionItem : undefined) as
    | IDataObject
    | undefined;

  return {
    deliveryId: envelope.id || getHeaderValue(headers, 'openscrum-delivery') || null,
    event: envelope.event,
    createdAt: envelope.createdAt,
    organizationId: envelope.organizationId ?? null,
    signatureVerified,
    data,
    ...(meeting ? { meeting } : {}),
    ...(story ? { story } : {}),
    ...(actionItem ? { actionItem } : {}),
    ...(data.estimate !== undefined ? { estimate: data.estimate } : {}),
    ...(data.outcome !== undefined ? { outcome: data.outcome } : {}),
    ...(data.splitTitles !== undefined ? { splitTitles: data.splitTitles } : {}),
  };
}

export class OpenScrumTrigger implements INodeType {
  description: INodeTypeDescription = {
    displayName: 'OpenSCRUM Trigger',
    name: 'openScrumTrigger',
    icon: 'file:openscrum.svg',
    group: ['trigger'],
    version: 1,
    subtitle: '={{$parameter["events"].join(", ")}}',
    description:
      'Starts an n8n workflow when OpenSCRUM delivers a signed webhook event. Paste this node’s Webhook URL into OpenSCRUM Settings → Webhooks.',
    defaults: {
      name: 'OpenSCRUM Trigger',
    },
    inputs: [],
    outputs: ['main'],
    webhooks: [
      {
        name: 'default',
        httpMethod: 'POST',
        responseMode: 'onReceived',
        path: 'openscrum',
      },
    ],
    properties: [
      {
        displayName:
          'OpenSCRUM personal API tokens cannot create or modify organisation webhooks. Copy this node’s Webhook URL and paste it under Settings → Webhooks in OpenSCRUM (owners and admins), then paste the signing secret (whsec_…) below.',
        name: 'setupNotice',
        type: 'notice',
        default: '',
      },
      {
        displayName: 'Events',
        name: 'events',
        type: 'multiOptions',
        required: true,
        default: ['estimate.agreed'],
        description: 'OpenSCRUM webhook events that should trigger this workflow.',
        options: OPENSCRUM_WEBHOOK_EVENTS.map((event) => ({
          name: EVENT_LABELS[event].name,
          value: event,
          description: EVENT_LABELS[event].description,
        })),
      },
      {
        displayName: 'Webhook Signing Secret',
        name: 'signingSecret',
        type: 'string',
        typeOptions: { password: true },
        default: '',
        placeholder: 'whsec_...',
        description:
          'Optional signing secret copied when creating the webhook in OpenSCRUM Settings → Webhooks. When set, every incoming request must carry a valid HMAC-SHA-256 OpenSCRUM-Signature header.',
      },
      {
        displayName: 'Signature Tolerance (Seconds)',
        name: 'toleranceSeconds',
        type: 'number',
        typeOptions: { minValue: 0, maxValue: 86400 },
        default: 300,
        description:
          'Maximum allowed clock skew between the signature timestamp and now (default 300 seconds). Set to 0 to skip timestamp age checks.',
      },
      {
        displayName: 'Ignore Test Events',
        name: 'ignoreTestEvents',
        type: 'boolean',
        default: true,
        description:
          'Acknowledge OpenSCRUM’s "Send a test event" (webhook.test) deliveries with HTTP 200 without triggering downstream workflow nodes.',
      },
    ],
  };

  async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
    const req = this.getRequestObject();
    const res = this.getResponseObject();
    const headers = this.getHeaderData();
    const body = this.getBodyData();

    const signingSecret = String(this.getNodeParameter('signingSecret', '') ?? '').trim();
    const toleranceSeconds = Number(this.getNodeParameter('toleranceSeconds', 300));
    const ignoreTestEvents = Boolean(this.getNodeParameter('ignoreTestEvents', true));
    const subscribedEvents = (this.getNodeParameter('events', []) as string[]) ?? [];

    let signatureVerified = false;
    if (signingSecret) {
      const signatureHeader = getHeaderValue(headers, 'openscrum-signature', 'x-openscrum-signature');
      const rawBody =
        req.rawBody !== undefined
          ? req.rawBody
          : typeof req.body === 'string' || Buffer.isBuffer(req.body)
            ? req.body
            : JSON.stringify(body);
      const verification = verifyOpenScrumSignature(signingSecret, signatureHeader, rawBody, {
        toleranceSeconds: Number.isFinite(toleranceSeconds) ? toleranceSeconds : 300,
      });
      if (!verification.valid) {
        res.status(401).json({ error: verification.reason ?? 'Invalid OpenSCRUM webhook signature.' });
        return { noWebhookResponse: true };
      }
      signatureVerified = true;
    }

    const envelope = body as unknown as WebhookEnvelope;
    const eventName =
      (typeof envelope?.event === 'string' && envelope.event) ||
      getHeaderValue(headers, 'openscrum-event') ||
      '';

    if (!eventName) {
      res.status(400).json({ error: 'Missing OpenSCRUM webhook event name.' });
      return { noWebhookResponse: true };
    }

    if (eventName === 'webhook.test' && ignoreTestEvents) {
      return {
        webhookResponse: { received: true, test: true, signatureVerified },
      };
    }

    if (eventName !== 'webhook.test' && subscribedEvents.length > 0 && !subscribedEvents.includes(eventName)) {
      return {
        webhookResponse: { received: true, ignored: true, event: eventName },
      };
    }

    const output = formatTriggerPayload(
      {
        id: typeof envelope.id === 'string' ? envelope.id : '',
        event: eventName,
        createdAt: typeof envelope.createdAt === 'string' ? envelope.createdAt : new Date().toISOString(),
        ...(typeof envelope.organizationId === 'string' ? { organizationId: envelope.organizationId } : {}),
        data: envelope.data && typeof envelope.data === 'object' ? envelope.data : {},
      },
      headers,
      signatureVerified,
    );

    return {
      webhookResponse: { received: true, event: eventName },
      workflowData: [this.helpers.returnJsonArray(output)],
    };
  }
}
