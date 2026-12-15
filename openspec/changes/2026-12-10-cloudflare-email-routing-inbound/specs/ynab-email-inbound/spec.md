# Spec Delta

## Purpose

Defines how an order confirmation email reaches the YNAB app: the address it
is sent to, what receives it, what shape it takes on the way in, what happens
when delivery fails, and what has to be true before the previous path may be
retired.

## ADDED Requirements

### Requirement: Order email reaches the app without a third-party mailbox

An order confirmation email SHALL be able to reach the app at an address on
our own domain, delivered by a service that does not hold the mail and does
not queue it. The app SHALL NOT depend on a third-party mailbox vendor for
the availability of its inbound path.

#### Scenario: A vendor the app depends on is unavailable

- **WHEN** a third-party service the inbound path relies on is unavailable
- **THEN** an order confirmation sent to our own address is still received and processed, provided a second path is in place

#### Scenario: The inbound address is inspected

- **WHEN** the address the operator's Gmail filter forwards to is looked up
- **THEN** it is on a domain we control, and no mail server runs on our hosts to receive it

### Requirement: The Worker speaks the app's existing webhook envelope

A Cloudflare Worker SHALL deliver each received message to the app's webhook
in the exact shape the app parses: the message-id, the from address, the to
address, the subject, the HTML body and the text body. The application's
code SHALL NOT change to accommodate the new path.

#### Scenario: A message arrives at the Worker

- **WHEN** the Worker receives a message for the inbound address
- **THEN** it POSTs to the app's webhook a payload carrying the message-id, the from address, the to address, the subject, the HTML body and the text body

#### Scenario: The app's parser is unchanged

- **WHEN** the change is deployed
- **THEN** no file under the application's source tree is modified, and the existing parser reads the new path's messages without change

### Requirement: The forwarding identity is preserved

The delivery SHALL carry the address of the mailbox that received the
original message — the forwarding person's address — so that the app
attributes the transaction to the same YNAB account it would have before.
Where the receiving address is the only address available, the delivery
SHALL still reach the app and the app's sender allow-list SHALL reject it
loudly.

#### Scenario: A forwarded order arrives

- **WHEN** an order confirmation is forwarded from a known mailbox
- **THEN** the transaction is created against the same YNAB account that the previous path created it against

#### Scenario: The forwarding address cannot be determined

- **WHEN** a message arrives with no address identifying the forwarding mailbox
- **THEN** the app records the message as an unknown sender and notifies the operator, rather than filing it silently

### Requirement: A delivery failure is not silent

The Worker SHALL retry a failed delivery and SHALL log every failure with
the message-id of the message it could not deliver.

#### Scenario: The app is unreachable

- **WHEN** the Worker cannot deliver a message after its retries
- **THEN** the failure is logged with the message-id, and the second inbound path remains in place to cover the gap

### Requirement: The inbound path holds no credential and no mail store

The Worker SHALL hold no credential of its own, SHALL NOT be reachable on the
public internet, and SHALL NOT store the mail it receives.

#### Scenario: The Worker's configuration is inspected

- **WHEN** the Worker's source and configuration are read
- **THEN** there is no secret in either, the script is not published to `workers.dev`, and there is no code path that writes the message anywhere

### Requirement: A forwarding confirmation is not an order email

Gmail's confirmation of a forwarding address SHALL be told apart from an
order email. It SHALL NOT be parsed as an order, SHALL NOT raise an
"unprocessable order" alert, and the code it carries SHALL be reported to
the operator with the place to paste it.

#### Scenario: Gmail confirms the forwarding address

- **WHEN** Gmail's forwarding confirmation arrives on the inbound address
- **THEN** it is recorded under its own status, the operator is told the confirmation code and where to paste it, and no order parse is attempted

#### Scenario: An order email carries a confirmation code

- **WHEN** an order email mentions an order confirmation code
- **THEN** it is still treated as an order email and parsed as one

#### Scenario: A confirmation is delivered to the order path by mistake

- **WHEN** a forwarding confirmation reaches the order webhook
- **THEN** it is handled as a confirmation rather than as an order

### Requirement: The old path is retired only on proof

The previous inbound path SHALL remain in place until an order has been
captured end to end through the new one, and the application's own settings
SHALL stop pointing at a decommissioned endpoint.

#### Scenario: The change is complete

- **WHEN** the new path has processed a real order and the old forward has been retired
- **THEN** no message reaches the app through the old path, and the app's inbound settings name the new address and the app's own webhook URL
