import test from 'node:test';
import assert from 'node:assert/strict';
import {
    parseNumber,
    calcSaturationVaporPressure,
    calcMoistAirState,
    calculateEconet,
    classifyEfficiency
} from './calculator.js';

test('parseNumber handles Finnish commas and blanks', () => {
    assert.equal(parseNumber('-10,5'), -10.5);
    assert.equal(parseNumber(' 21.0 '), 21.0);
    assert.equal(parseNumber(''), null);
    assert.ok(Number.isNaN(parseNumber('abc')));
});

test('calcMoistAirState computes accurate enthalpy and humidity ratio at 20C 50% RH', () => {
    const pws20 = calcSaturationVaporPressure(20);
    assert.ok(Math.abs(pws20 - 2338) < 10);

    const state = calcMoistAirState(20, 50);
    // Expected x ~ 7.26 g/kg, h ~ 38.5 kJ/kg, rho_da ~ 1.19 kg/m3
    assert.ok(Math.abs(state.humidityRatioGKg - 7.26) < 0.15);
    assert.ok(Math.abs(state.enthalpy - 38.5) < 0.4);
    assert.ok(Math.abs(state.dryAirDensity - 1.19) < 0.02);
});

test('dry process matches legacy temperature efficiency and sensible power', () => {
    const out = calculateEconet({
        ulko: -10,
        tulo: 18,
        poisto: 21,
        jate: 2,
        flowTulo: 0.8,
        flowPoisto: 1.0,
        isHumidityActive: false,
        isLiquidActive: false
    });

    assert.equal(out.ok, true);
    // r = 0.8 => (1+r)/2 = 0.9; (28/31)*100*0.9 = 81.29%
    assert.ok(Math.abs(out.results.tuloHyoty - 81.2903) < 0.01);
    // extract: (19/31)*100*0.9 = 55.16%
    assert.ok(Math.abs(out.results.poistoHyoty - 55.1613) < 0.01);
    // pIlmaTulo = 0.8 * 1.2 * 28 = 26.88 kW
    assert.ok(Math.abs(out.results.pIlmaTulo - 26.88) < 0.01);
    // pIlmaPoisto = 1.0 * 1.2 * 19 = 22.8 kW
    assert.ok(Math.abs(out.results.pIlmaPoisto - 22.8) < 0.01);
    assert.equal(out.results.airStates, null);
});

test('enthalpy process calculates efficiency and latent-inclusive powers via enthalpy', () => {
    const s00 = calcMoistAirState(-12, 85);
    const s10 = calcMoistAirState(16.5, 11);
    const s20 = calcMoistAirState(21.5, 40);
    const s21 = calcMoistAirState(1.5, 95);

    const out = calculateEconet({
        ulko: -12,
        tulo: 16.5,
        poisto: 21.5,
        jate: 1.5,
        flowTulo: 1.2,
        flowPoisto: 1.2,
        isHumidityActive: true,
        rhUlko: 85,
        rhTulo: 11,
        rhPoisto: 40,
        rhJate: 95,
        isLiquidActive: false
    });

    assert.equal(out.ok, true);
    const expectedTuloEff = ((s10.enthalpy - s00.enthalpy) / (s20.enthalpy - s00.enthalpy)) * 100;
    const expectedPoistoEff = ((s20.enthalpy - s21.enthalpy) / (s20.enthalpy - s00.enthalpy)) * 100;
    const expectedSupplyPower = 1.2 * s10.dryAirDensity * (s10.enthalpy - s00.enthalpy);
    const expectedExtractPower = 1.2 * s20.dryAirDensity * (s20.enthalpy - s21.enthalpy);

    assert.ok(Math.abs(out.results.tuloHyoty - expectedTuloEff) < 0.01);
    assert.ok(Math.abs(out.results.poistoHyoty - expectedPoistoEff) < 0.01);
    assert.ok(Math.abs(out.results.pIlmaTulo - expectedSupplyPower) < 0.01);
    assert.ok(Math.abs(out.results.pIlmaPoisto - expectedExtractPower) < 0.01);
    // Dry-bulb reference efficiencies must also be computed alongside enthalpy efficiency
    assert.ok(Math.abs(out.results.tuloTempHyoty - ((16.5 - (-12)) / (21.5 - (-12))) * 100) < 0.01);
    assert.ok(Math.abs(out.results.poistoTempHyoty - ((21.5 - 1.5) / (21.5 - (-12))) * 100) < 0.01);
    // Extract power with condensation must significantly exceed sensible-only power (1.2*1.2*20 = 28.8 kW)
    assert.ok(out.results.pIlmaPoisto > 35);
});

test('enthalpy process with external energy applies liquid factor to enthalpy efficiency', () => {
    const s00 = calcMoistAirState(-12, 85);
    const s10 = calcMoistAirState(16.5, 11);
    const s20 = calcMoistAirState(21.5, 40);

    const out = calculateEconet({
        ulko: -12,
        tulo: 16.5,
        poisto: 21.5,
        isHumidityActive: true,
        rhUlko: 85,
        rhTulo: 11,
        rhPoisto: 40,
        isLiquidActive: true,
        gt40: 14.5,
        gt41: -2.5,
        gt42: 11.8,
        flowLiquid: 0.85,
        egPct: 30
    });

    assert.equal(out.ok, true);
    const liqFactor = (11.8 - (-2.5)) / (14.5 - (-2.5));
    const expected = liqFactor * ((s10.enthalpy - s00.enthalpy) / (s20.enthalpy - s00.enthalpy)) * 100;
    assert.ok(Math.abs(out.results.tuloHyoty - expected) < 0.01);
    assert.ok(out.results.pNesteUlkoinen > 0);
});

test('validation rejects missing or out-of-range RH values when humidity mode is active', () => {
    const missingRh = calculateEconet({
        ulko: -10,
        tulo: 18,
        poisto: 21,
        isHumidityActive: true,
        rhUlko: 80,
        rhTulo: null,
        rhPoisto: 40
    });
    assert.equal(missingRh.ok, false);
    assert.equal(missingRh.errorKey, 'err_humidity_required');
    assert.deepEqual(missingRh.invalidFields, ['rhTulo']);

    const outOfRange = calculateEconet({
        ulko: -10,
        tulo: 18,
        poisto: 21,
        isHumidityActive: true,
        rhUlko: 110,
        rhTulo: 20,
        rhPoisto: 40
    });
    assert.equal(outOfRange.ok, false);
    assert.equal(outOfRange.errorKey, 'err_humidity_required');

    const missingExhaustRh = calculateEconet({
        ulko: -10,
        tulo: 18,
        poisto: 21,
        jate: 2,
        isHumidityActive: true,
        rhUlko: 80,
        rhTulo: 20,
        rhPoisto: 40,
        rhJate: null
    });
    assert.equal(missingExhaustRh.ok, false);
    assert.equal(missingExhaustRh.errorKey, 'err_humidity_exhaust');
});

test('classifyEfficiency uses lower thresholds for enthalpy mode than dry mode', () => {
    assert.equal(classifyEfficiency(49.1, false).level, 'low');
    assert.equal(classifyEfficiency(49.1, true).level, 'warn');
    assert.equal(classifyEfficiency(39.9, true).level, 'low');
    assert.equal(classifyEfficiency(55.0, true).level, 'good');
    assert.equal(classifyEfficiency(63.0, false).level, 'warn');
    assert.equal(classifyEfficiency(67.0, false).level, 'good');
});

test('enthalpy mode handles equal outdoor and extract temperatures safely for reference temp efficiency', () => {
    const out = calculateEconet({
        ulko: 20,
        tulo: 20,
        poisto: 20,
        isHumidityActive: true,
        rhUlko: 80,
        rhTulo: 50,
        rhPoisto: 30
    });
    assert.equal(out.ok, true);
    assert.equal(out.results.tuloTempHyoty, null);
    assert.equal(out.results.poistoTempHyoty, null);
});

