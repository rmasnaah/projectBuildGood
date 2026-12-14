/**
 * Builds the "call 911" text sent to the OWNER after the escalation stages
 * (0: lingering at the door, 1: working at the lock, 2: kicking) all occur.
 * First Guard never contacts 911 itself; the owner decides and calls.
 * Wording describes what the camera flagged, never a confirmed crime:
 * knowingly false 911 reports are illegal (Michigan MCL 750.411a).
 */
export type PropertyInfo = {
  /** Full street address, city, state. */
  address: string;
  /** Nearest cross street or landmark, helps dispatchers find the house. */
  crossStreet?: string;
  /** Which entrance the camera watches, e.g. "front door, faces Elm St". */
  entrance: string;
  /** Police dispatch number for the PROPERTY's area. 911 from a phone elsewhere reaches the wrong center. */
  localDispatchPhone?: string;
  /** Standing notes for responders, e.g. "dog inside", "gate code 1234". */
  responderNotes?: string;
  /** IANA time zone of the property, e.g. "America/Detroit". */
  timeZone: string;
};

export type EscalationIncident = {
  lingerStartedAt: number;
  lingerSeconds: number;
  lockWorkAt: number;
  /** Present when the object detector named the tool. */
  tool?: string;
  kickTimes: number[];
  /** Pose model sees at most this many people; it is a lower bound. */
  peopleSeen: number;
};

function clock(ms: number, timeZone: string) {
  return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone }).format(new Date(ms));
}

export function buildCallScriptSms(property: PropertyInfo, incident: EscalationIncident): string {
  const t = (ms: number) => clock(ms, property.timeZone);
  const lastKick = incident.kickTimes.at(-1) ?? incident.lockWorkAt;
  const kicks = incident.kickTimes.length;
  const people = incident.peopleSeen > 1 ? `at least ${incident.peopleSeen} people` : "at least 1 person";
  const tool = incident.tool ? `a possible ${incident.tool}` : "hands";
  const where = property.crossStreet ? `${property.address}, near ${property.crossStreet}` : property.address;
  const away = property.localDispatchPhone ? ` If you are NOT near home, call ${property.localDispatchPhone} (police for that address) instead.` : "";

  return [
    `FIRST GUARD URGENT: possible break-in at ${property.address} (${property.entrance}), last activity ${t(lastKick)}.`,
    `If anyone is home: move away from the door, lock yourself in a room. Do not confront.`,
    `CALL 911 now.${away}`,
    `SAY: "I want to report a possible break-in in progress at ${where}. My security camera at the ${property.entrance} flagged ${people} at the door for about ${Math.round(incident.lingerSeconds)} seconds starting ${t(incident.lingerStartedAt)}, then working at the lock with ${tool} at ${t(incident.lockWorkAt)}, then kicking the door ${kicks} time${kicks === 1 ? "" : "s"}, last at ${t(lastKick)}. I [am / am not] home. [Number] people are inside. My camera hides faces, so I cannot describe them.${property.responderNotes ? ` Note: ${property.responderNotes}.` : ""}"`,
    `Stay on the line. Automated alert; not confirmed.`,
  ].join("\n");
}
