# ynab-bank-import-matching Specification

## Purpose

Defines how an order the app reads from an email is matched to a bank-imported transaction on the same charge, so that the charge is carried once in the budget and carries the description the email gave it.

## Requirements

### Requirement: An email order is written onto the matching bank import

Where the budget holds a bank-imported transaction with the same account, the same amount and the same date as the order an email describes, the description the email gives SHALL be written onto that imported transaction, and no second transaction SHALL be created.

#### Scenario: The order total equals a bank-imported charge

- **WHEN** an order email states a total that equals a bank-imported transaction on the same account and the same date
- **THEN** the imported transaction carries the description from the email, and only one transaction exists for that charge

#### Scenario: No bank-imported transaction matches

- **WHEN** an order email states a total that no bank-imported transaction matches
- **THEN** the transaction is written on its own, in the form the app writes today

### Requirement: A match requires the same amount and the same date

A bank-imported transaction SHALL be matched to an order only when its amount equals the order amount to the penny and its date is the same day. An amount that differs, or a date that differs, SHALL NOT be treated as a match.

#### Scenario: The imported amount differs from the order amount

- **WHEN** a bank-imported transaction on the same account and date has an amount that differs from the order amount
- **THEN** neither transaction is changed, and the mismatch is recorded in the activity log

#### Scenario: The imported amount matches but the date differs

- **WHEN** a bank-imported transaction has the same amount as the order but a different date
- **THEN** neither transaction is changed

### Requirement: An import that no email describes is left alone

The app SHALL NOT change a bank-imported transaction that no email describes.

#### Scenario: A bank import has no matching email

- **WHEN** a bank-imported transaction exists that no email describes
- **THEN** its amount, payee, category and memo are left unchanged

### Requirement: The description written onto an import is the email's description

The description written onto a matched bank-imported transaction SHALL carry the forwarder's name and the item description from the email, in the same form the app uses for a transaction it writes itself.

#### Scenario: A matched import is described

- **WHEN** an email describes an order that matches a bank-imported transaction
- **THEN** the matched transaction's memo names the forwarder and the items, and carries the same wording as a transaction written from an email
