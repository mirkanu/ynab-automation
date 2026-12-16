# Spec Delta

## MODIFIED Requirements

### Requirement: The amount written to YNAB is checked against the email

Before a transaction is written, the parsed amount SHALL be compared with the amounts visible in the same email. When the parsed amount is exactly one hundred times a visible price, the visible price SHALL be used instead, and the original parsed amount SHALL be recorded in the activity log alongside the amount that was written.

#### Scenario: The parser drops a decimal point

- **WHEN** the parsed amount is exactly one hundred times a price visible in the email
- **THEN** the transaction is written with the visible price, and the activity log records the amount the parser returned

#### Scenario: The parsed amount is one of the visible prices

- **WHEN** the parsed amount matches a price visible in the email
- **THEN** the transaction is written with the parsed amount, and no correction is recorded

#### Scenario: The parsed amount is neither a visible price nor one hundred times one

- **WHEN** the parsed amount matches no visible price, or matches one only as an unrelated multiple
- **THEN** the transaction is written with the parsed amount, unchanged

#### Scenario: The email shows no price

- **WHEN** no price is visible in the email
- **THEN** no correction is made to the parsed amount

## ADDED Requirements

### Requirement: The amount written to YNAB is an order total, not a line-item price

The amount written to YNAB SHALL be an order total. Where an email states an order total, that total SHALL be the amount written, and a price of an individual item shown in the same email SHALL NOT be written as the amount of the order.

#### Scenario: The email states a total and an item price

- **WHEN** an email states an order total and also shows the price of an individual item, and the two differ
- **THEN** the transaction is written with the order total

#### Scenario: The email states a total that matches its item price

- **WHEN** an email states an order total that is the same as the price of its only item
- **THEN** the transaction is written with that amount

#### Scenario: The email states no total

- **WHEN** an email states no order total
- **THEN** this requirement places no constraint on the amount, and the amount is decided by the rules for that email's class
