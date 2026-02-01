// list of all event types validation by using set for lookup performance
const VALID_EVENT_TYPES = new Set([
    "port_arrival",
    "port_departure",
    "customs_clearance",
    "customs_hold",
    "road_checkpoint",
    "lcl_pickup",
    "transshipment_arrival",
    "in_transit"
]);

// creating the order of events so that i can get the progress of it starting lcl_pickup to road_checkpoiny in this myn road_checkpoint will be 100%
const EVENT_ORDER = [
    "lcl_pickup",
    "port_arrival",
    "customs_clearance",
    "customs_hold",
    "port_departure",
    "transshipment_arrival",
    "in_transit",
    "road_checkpoint"
];

/* its basically a helper  function to add anomalies and prevent duplicate anomalies 
if it has same type*/
function addAnomaly(container, anomaly) {
    const exists = container.anomalies.some(
        a => a.type === anomaly.type
    );
    if (!exists) container.anomalies.push(anomaly);
}


class ContainerEventProcessor {
    constructor() {
        //using  map to store unique values and validation error to store validation
        this.containers = new Map();
        this.validationErrors = [];
    }

    /*it a entry point and it accepts batch  of event and return final output*/
    process(events) {
        for (const event of events) {
            const error = this.validate(event);
            if (error) {
                this.validationErrors.push({ event, error });
                continue;
            }
            this.ingest(event);
        }

        return this.buildOutput();
    }

    /* 
    validate function: it ensures that required fields are present or not
      
    */
    validate(event) {
        //Container ID must not be empty
        if (!event.container_id) return "Container ID must not be empty";

        if (!VALID_EVENT_TYPES.has(event.event_type))
            return `Invalid event type: ${event.event_type}`;

        if (isNaN(Date.parse(event.timestamp)))
            return "Invalid ISO 8601 timestamp";

        if (
            event.event_type === "port_arrival" &&
            !event.metadata?.expected_arrival
        ) {
            return "expected_arrival required for port_arrival";
        }

        if (
            event.event_type === "customs_clearance" &&
            !event.metadata?.clearance_status
        ) {
            return "clearance_status required for customs_clearance";
        }

        return null;
    }

    /*
    it handles the intialization of container ,late arrival detect, and chornological ordering
    */
    ingest(event) {
        const id = event.container_id;
        /*create containre if entry doesn't exist */
        if (!this.containers.has(id)) {
            this.containers.set(id, {
                container_id: id,
                events: [],
                anomalies: []
            });
        }

        const container = this.containers.get(id);
        const eventTime = new Date(event.timestamp);


        const enrichedEvent = { ...event, eventTime };

        // calulating late arrival if event type is port_arrival and delayed by more than  2 hours
        if (
            enrichedEvent.event_type === "port_arrival" &&
            enrichedEvent.metadata?.expected_arrival
        ) {
            const expected = new Date(enrichedEvent.metadata.expected_arrival);
            const delayMinutes = (eventTime - expected) / (1000 * 60);

            if (delayMinutes > 120) {
                enrichedEvent.delay_minutes = Math.round(delayMinutes);

                addAnomaly(container, {
                    type: "late_arrival",
                    message: `Container arrived ${Math.round(
                        delayMinutes
                    )} minutes after expected time`
                });
            }
        }

        //storing event and keeping its timeline in sorted form
        container.events.push(enrichedEvent);
        container.events.sort((a, b) => a.eventTime - b.eventTime);


        this.detectAnomalies(container);
    }


    /* 
    detect anomalies which require comparison
    */
    detectAnomalies(container) {
        const events = container.events;
        const n = events.length;
        if (n < 2) return;

        const curr = events[n - 1];
        const prev = events[n - 2];

        const diffHours =
            (curr.eventTime - prev.eventTime) / (1000 * 60 * 60);

        // if there occurs a gap then show this if its more than 24 hours between two events that are consecutive
        if (diffHours > 24) {
            container.anomalies.push({
                type: "unusual_gap",
                message: `More than 24 hours gap between events`
            });
        }

        // if any event occur duplicate time in events 
        if (curr.event_type === prev.event_type && diffHours < 1) {
            container.anomalies.push({
                type: "duplicate_event",
                message: `Duplicate ${curr.event_type} within 1 hour`
            });
        }


        const prevIdx = EVENT_ORDER.indexOf(prev.event_type);
        const currIdx = EVENT_ORDER.indexOf(curr.event_type);
        if (currIdx !== -1 && prevIdx !== -1 && currIdx < prevIdx) {
            container.anomalies.push({
                type: "out_of_sequence",
                message: `${curr.event_type} occurred before ${prev.event_type}`
            });
        }

        // checking Late Arrival
        const arrivalEvent =
            curr.event_type === "port_arrival"
                ? curr
                : prev.event_type === "port_arrival"
                    ? prev
                    : null;

        if (arrivalEvent && arrivalEvent.metadata?.expected_arrival) {
            const expected = new Date(arrivalEvent.metadata.expected_arrival);
            const actual = arrivalEvent.eventTime;

            const delayMinutes =
                (actual - expected) / (1000 * 60);
            //if delay time is greater than 120 minutes then add this in anomlies
            if (delayMinutes > 120) {
                arrivalEvent.delay_minutes = Math.round(delayMinutes);

                addAnomaly(container, {
                    type: "late_arrival",
                    message: `Container arrived ${Math.round(
                        delayMinutes
                    )} minutes after expected time`
                });
            }
        }

    }


    /*it build the final response and summarizes each conatiner's latest state*/

    buildOutput() {
        const summaries = [];

        for (const container of this.containers.values()) {
            const last = container.events[container.events.length - 1];
            const idx = EVENT_ORDER.indexOf(last.event_type);

            //so as per me road-checkpoint is last destination and lcl_pickup is start  so road_checkpoint will be treated as 100% and others proportinally 
            const progress =
                idx === EVENT_ORDER.length - 1
                    ? 100
                    : Math.round((idx / EVENT_ORDER.length) * 100);


            summaries.push({
                container_id: container.container_id,
                current_status: last.event_type,
                current_location: last.location,
                last_event_time: last.timestamp,
                timeline: container.events.map(e => ({
                    event_type: e.event_type,
                    timestamp: e.timestamp,
                    location: e.location,
                    delay_minutes: e.delay_minutes || 0
                })),
                anomalies: container.anomalies,
                journey_progress: Math.min(
                    100,
                    progress
                )
            });
        }

        return {
            containers: summaries,
            validation_errors: this.validationErrors
        };
    }
}

module.exports = ContainerEventProcessor;
