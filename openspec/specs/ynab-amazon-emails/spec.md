# ynab-amazon-emails Specification

## Purpose

Defines how an Amazon email is classified before anything is written to the budget, and what each class of Amazon email may contribute: the order confirmation may supply the order total, and nothing else may.

## Requirements

### Requirement: An Amazon shipment notice writes no transaction

An email that reports the status of a shipment — dispatched, out for delivery or delivered — SHALL NOT write a transaction and SHALL NOT raise an alert to the operator. It SHALL be recorded in the activity log under its own status.

#### Scenario: A dispatched notice carries a price

- **WHEN** an Amazon email reports that a package has been dispatched and shows a price
- **THEN** no transaction is written, no alert is sent to the operator, and the notice is recorded in the activity log under a status that says no price was expected

#### Scenario: An out-for-delivery notice carries no price

- **WHEN** an Amazon email reports that a package is out for delivery and shows no price
- **THEN** no transaction is written, no alert is sent to the operator, and the notice is recorded in the activity log under a status that says no price was expected

### Requirement: An Amazon subscription notice writes no transaction

An email that announces an upcoming Subscribe & Save delivery, the price of a subscription, or a newly created subscription — before the charge has been made — SHALL NOT write a transaction and SHALL NOT raise an alert to the operator.

#### Scenario: A reminder announces an upcoming delivery and a price change

- **WHEN** an Amazon email announces a subscription delivery, its unit price and its next charge, and no order has been charged
- **THEN** no transaction is written and no alert is sent to the operator

#### Scenario: A notice confirms that a subscription was set up

- **WHEN** an Amazon email confirms that a new subscription has been created
- **THEN** no transaction is written and no alert is sent to the operator

### Requirement: An Amazon order confirmation supplies the order total

An Amazon order confirmation SHALL be the only Amazon email that may supply an amount to the budget, and the amount it supplies SHALL be the order total the confirmation states.

#### Scenario: The confirmation states a total and the same email shows line-item prices

- **WHEN** an Amazon order confirmation states an order total and also shows the price of individual items
- **THEN** the transaction is written with the stated order total

#### Scenario: A shipment notice follows the confirmation for the same order

- **WHEN** an order confirmation for an order has already been written as a transaction and a shipment notice for that same order arrives
- **THEN** no second transaction is written for that order

### Requirement: An Amazon email with no order total writes no transaction

An Amazon email that states no order total SHALL NOT write a transaction and SHALL NOT raise an alert to the operator.

#### Scenario: An Amazon email states no order total

- **WHEN** an Amazon email arrives that states no order total
- **THEN** no transaction is written, no alert is sent to the operator, and the email is recorded in the activity log under a status that says no total was found
