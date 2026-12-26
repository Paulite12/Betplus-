import test from 'node:test';
import assert from 'node:assert/strict';
import { shouldProtectActiveStage4Ticket } from './db';

test('shouldProtectActiveStage4Ticket blocks empty 0-leg rebuilds from wiping booked or non-empty slips', () => {
  assert.equal(
    shouldProtectActiveStage4Ticket({
      existingBookingCode: 'NYFM06',
      existingSettlementStatus: 'PENDING',
      existingLegCount: 2,
      incomingLegCount: 0,
      incomingBookingCode: null,
    }),
    true
  );
  assert.equal(
    shouldProtectActiveStage4Ticket({
      existingBookingCode: null,
      existingSettlementStatus: 'PENDING',
      existingLegCount: 3,
      incomingLegCount: 0,
      incomingBookingCode: null,
    }),
    true
  );
  assert.equal(
    shouldProtectActiveStage4Ticket({
      existingBookingCode: null,
      existingSettlementStatus: 'PENDING',
      existingLegCount: 0,
      incomingLegCount: 0,
      incomingBookingCode: null,
    }),
    false
  );
});

test('shouldProtectActiveStage4Ticket blocks overwriting settled WON/LOST booked codes even with non-empty rebuilds', () => {
  assert.equal(
    shouldProtectActiveStage4Ticket({
      existingBookingCode: 'KBG1VZ',
      existingSettlementStatus: 'WON',
      existingLegCount: 2,
      incomingLegCount: 2,
      incomingBookingCode: 'NEW123',
    }),
    true
  );
  assert.equal(
    shouldProtectActiveStage4Ticket({
      existingBookingCode: 'QE0D6C',
      existingSettlementStatus: 'LOST',
      existingLegCount: 2,
      incomingLegCount: 4,
      incomingBookingCode: null,
    }),
    true
  );
});

test('shouldProtectActiveStage4Ticket blocks shrinking an active booked code with an unbooked rebuild', () => {
  assert.equal(
    shouldProtectActiveStage4Ticket({
      existingBookingCode: 'WGUSUQ',
      existingSettlementStatus: 'PENDING',
      existingLegCount: 15,
      incomingLegCount: 4,
      incomingBookingCode: null,
    }),
    true
  );
  // Legitimate pre-kickoff upgrade with full non-empty unbooked or booked legs is allowed
  assert.equal(
    shouldProtectActiveStage4Ticket({
      existingBookingCode: null,
      existingSettlementStatus: 'PENDING',
      existingLegCount: 3,
      incomingLegCount: 3,
      incomingBookingCode: null,
    }),
    false
  );
});
