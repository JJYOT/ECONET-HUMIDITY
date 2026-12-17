export const STANDARD_ATM_PA = 101325;

export function parseNumber(val) {
    if (val === null || val === undefined) return null;
    const trimmed = String(val).trim();
    if (trimmed === '') return null;
    const parsed = parseFloat(trimmed.replace(',', '.'));
    return Number.isFinite(parsed) ? parsed : NaN;
}

/**
 * Magnus-Tetens saturation vapor pressure (Pa) over liquid water (T >= 0) or ice (T < 0).
 */
export function calcSaturationVaporPressure(tempC) {
    if (tempC >= 0) {
        return 610.78 * Math.exp((17.27 * tempC) / (tempC + 237.3));
    }
    return 610.78 * Math.exp((21.875 * tempC) / (tempC + 265.5));
}

/**
 * Psychrometric state of moist air at atmospheric pressure (101.325 kPa).
 * Returns enthalpy (kJ/kg dry air), humidity ratio (kg/kg & g/kg), and dry-air density per m3 moist air (kg/m3).
 */
export function calcMoistAirState(tempC, rhPct, pressurePa = STANDARD_ATM_PA) {
    const clampedRh = Math.max(0, Math.min(100, rhPct));
    const pws = calcSaturationVaporPressure(tempC);
    const pw = Math.min(pressurePa * 0.99, (clampedRh / 100) * pws);
    const humidityRatio = 0.62198 * (pw / (pressurePa - pw));
    const enthalpy = 1.006 * tempC + humidityRatio * (2501 + 1.86 * tempC);
    const dryAirDensity = (pressurePa - pw) / (287.058 * (tempC + 273.15));

    return {
        tempC,
        rhPct: clampedRh,
        pws,
        pw,
        humidityRatio,
        humidityRatioGKg: humidityRatio * 1000,
        enthalpy,
        dryAirDensity
    };
}

export function calcGlycolProps(egPctRaw) {
    const egPct = egPctRaw !== null && egPctRaw !== undefined && !Number.isNaN(egPctRaw)
        ? Math.max(0, Math.min(100, egPctRaw))
        : 0;
    const conc = egPct / 100.0;
    const rho = 998 + (1113 - 998) * conc;
    const c = 4190 + (2360 - 4190) * conc;
    return { egPct, rho, c };
}

function isValidRh(v) {
    return v !== null && !Number.isNaN(v) && v >= 0 && v <= 100;
}

/**
 * Pure calculation for ECONET LTO efficiency and power balance.
 * Supports dry process (temperature-based) and humid process (enthalpy-based).
 */
export function calculateEconet(raw) {
    const {
        ulko,
        tulo,
        poisto,
        jate = null,
        flowTulo = null,
        flowPoisto = null,
        isHumidityActive = false,
        rhUlko = null,
        rhTulo = null,
        rhPoisto = null,
        rhJate = null,
        isLiquidActive = false,
        gt40 = null,
        gt41 = null,
        gt42 = null,
        flowLiquid = null,
        egPct: egPctRaw = 0
    } = raw;

    const invalidFields = [];

    if (ulko === null || Number.isNaN(ulko) || tulo === null || Number.isNaN(tulo) || poisto === null || Number.isNaN(poisto)) {
        if (ulko === null || Number.isNaN(ulko)) invalidFields.push('ulko');
        if (tulo === null || Number.isNaN(tulo)) invalidFields.push('tulo');
        if (poisto === null || Number.isNaN(poisto)) invalidFields.push('poisto');
        return { ok: false, errorKey: 'err_required', invalidFields };
    }

    if (!isHumidityActive && poisto === ulko) {
        return { ok: false, errorKey: 'err_equal_temp', invalidFields: ['poisto', 'ulko'] };
    }

    if (isHumidityActive) {
        if (!isValidRh(rhUlko) || !isValidRh(rhTulo) || !isValidRh(rhPoisto)) {
            if (!isValidRh(rhUlko)) invalidFields.push('rhUlko');
            if (!isValidRh(rhTulo)) invalidFields.push('rhTulo');
            if (!isValidRh(rhPoisto)) invalidFields.push('rhPoisto');
            return { ok: false, errorKey: 'err_humidity_required', invalidFields };
        }
        const hasJateTemp = jate !== null && !Number.isNaN(jate);
        const hasJateRhRaw = rhJate !== null && !Number.isNaN(rhJate);
        if (hasJateTemp && !isValidRh(rhJate)) {
            return { ok: false, errorKey: 'err_humidity_exhaust', invalidFields: ['rhJate'] };
        }
        if (!hasJateTemp && hasJateRhRaw) {
            return { ok: false, errorKey: 'err_humidity_exhaust_temp', invalidFields: ['jate'] };
        }
    }

    if (isLiquidActive && (gt40 === null || Number.isNaN(gt40) || gt41 === null || Number.isNaN(gt41) || gt42 === null || Number.isNaN(gt42))) {
        if (gt40 === null || Number.isNaN(gt40)) invalidFields.push('gt40');
        if (gt41 === null || Number.isNaN(gt41)) invalidFields.push('gt41');
        if (gt42 === null || Number.isNaN(gt42)) invalidFields.push('gt42');
        return { ok: false, errorKey: 'err_liquid', invalidFields };
    }

    if (isLiquidActive && gt40 === gt41) {
        return { ok: false, errorKey: 'err_equal_liquid', invalidFields: ['gt40', 'gt41'] };
    }

    const hasFlowTulo = flowTulo !== null && !Number.isNaN(flowTulo) && flowTulo > 0;
    const hasFlowPoisto = flowPoisto !== null && !Number.isNaN(flowPoisto) && flowPoisto > 0;
    const rLto = (hasFlowTulo && hasFlowPoisto) ? (flowTulo / flowPoisto) : null;

    let tuloHyoty = 0;
    let poistoHyoty = null;
    let tuloTempHyoty = null;
    let poistoTempHyoty = null;
    let pIlmaTulo = null;
    let pIlmaPoisto = null;
    let airStates = null;

    const cleanJate = (jate !== null && !Number.isNaN(jate)) ? jate : null;

    // Always compute dry-bulb temperature efficiency when poisto !== ulko
    if (Math.abs(poisto - ulko) >= 1e-6) {
        let tempSupply = 0;
        if (isLiquidActive) {
            const osoittaja = (gt42 - gt41) * (tulo - ulko);
            const nimittaja = (gt40 - gt41) * (poisto - ulko);
            if (nimittaja !== 0) tempSupply = (osoittaja / nimittaja) * 100;
        } else {
            tempSupply = ((tulo - ulko) / (poisto - ulko)) * 100;
        }
        if (rLto !== null) {
            tempSupply = ((1 + rLto) / 2) * tempSupply;
        }
        tuloTempHyoty = Math.max(0, Math.min(100, tempSupply));

        if (cleanJate !== null) {
            let tempExtract = ((poisto - cleanJate) / (poisto - ulko)) * 100;
            if (rLto !== null) {
                tempExtract = ((1 + rLto) / 2) * tempExtract;
            }
            poistoTempHyoty = Math.max(0, Math.min(100, tempExtract));
        }
    }

    if (isHumidityActive) {
        const s00 = calcMoistAirState(ulko, rhUlko);
        const s10 = calcMoistAirState(tulo, rhTulo);
        const s20 = calcMoistAirState(poisto, rhPoisto);
        const s21 = cleanJate !== null ? calcMoistAirState(cleanJate, rhJate) : null;

        if (Math.abs(s20.enthalpy - s00.enthalpy) < 1e-6) {
            return { ok: false, errorKey: 'err_equal_enthalpy', invalidFields: ['poisto', 'rhPoisto', 'ulko', 'rhUlko'] };
        }

        const deltaHSupply = s10.enthalpy - s00.enthalpy;
        const deltaHMax = s20.enthalpy - s00.enthalpy;

        if (isLiquidActive) {
            const osoittaja = (gt42 - gt41) * deltaHSupply;
            const nimittaja = (gt40 - gt41) * deltaHMax;
            if (nimittaja !== 0) tuloHyoty = (osoittaja / nimittaja) * 100;
        } else {
            tuloHyoty = (deltaHSupply / deltaHMax) * 100;
        }

        if (rLto !== null) {
            tuloHyoty = ((1 + rLto) / 2) * tuloHyoty;
        }
        tuloHyoty = Math.max(0, Math.min(100, tuloHyoty));

        if (s21) {
            poistoHyoty = ((s20.enthalpy - s21.enthalpy) / deltaHMax) * 100;
            if (rLto !== null) {
                poistoHyoty = ((1 + rLto) / 2) * poistoHyoty;
            }
            poistoHyoty = Math.max(0, Math.min(100, poistoHyoty));
        }

        pIlmaTulo = hasFlowTulo ? (flowTulo * s10.dryAirDensity * deltaHSupply) : null;
        pIlmaPoisto = (s21 && hasFlowPoisto) ? (flowPoisto * s20.dryAirDensity * (s20.enthalpy - s21.enthalpy)) : null;

        airStates = { s00, s10, s20, s21 };
    } else {
        tuloHyoty = tuloTempHyoty ?? 0;
        poistoHyoty = poistoTempHyoty;

        pIlmaTulo = hasFlowTulo ? flowTulo * 1.2 * (tulo - ulko) : null;
        pIlmaPoisto = (cleanJate !== null && hasFlowPoisto) ? flowPoisto * 1.2 * (poisto - cleanJate) : null;
    }

    const { egPct, rho, c } = calcGlycolProps(egPctRaw);
    const hasFlowLiquid = isLiquidActive && flowLiquid !== null && !Number.isNaN(flowLiquid) && flowLiquid > 0;

    const pNesteTulo = hasFlowLiquid ? (rho * c * flowLiquid * Math.abs(gt41 - gt40)) / 1000000.0 : null;
    const pNestePoisto = hasFlowLiquid ? (rho * c * flowLiquid * Math.abs(gt42 - gt41)) / 1000000.0 : null;
    const pNesteUlkoinen = hasFlowLiquid ? (rho * c * flowLiquid * Math.abs(gt40 - gt42)) / 1000000.0 : null;

    return {
        ok: true,
        inputs: {
            ulko,
            tulo,
            poisto,
            jate: cleanJate,
            flowTulo: (flowTulo !== null && !Number.isNaN(flowTulo)) ? flowTulo : null,
            flowPoisto: (flowPoisto !== null && !Number.isNaN(flowPoisto)) ? flowPoisto : null,
            isHumidityActive,
            rhUlko: isHumidityActive ? rhUlko : null,
            rhTulo: isHumidityActive ? rhTulo : null,
            rhPoisto: isHumidityActive ? rhPoisto : null,
            rhJate: (isHumidityActive && cleanJate !== null) ? rhJate : null,
            isLiquidActive,
            gt40: isLiquidActive ? gt40 : null,
            gt41: isLiquidActive ? gt41 : null,
            gt42: isLiquidActive ? gt42 : null,
            flowLiquid: (isLiquidActive && flowLiquid !== null && !Number.isNaN(flowLiquid)) ? flowLiquid : null,
            egPct: isLiquidActive ? egPct : 0,
            rho,
            c
        },
        results: {
            tuloHyoty,
            poistoHyoty,
            tuloTempHyoty,
            poistoTempHyoty,
            rLto,
            pIlmaTulo,
            pNesteTulo,
            pIlmaPoisto,
            pNestePoisto,
            pNesteUlkoinen,
            airStates
        }
    };
}

/**
 * Classifies efficiency rating using dry-bulb thresholds (50 / 67%)
 * or lower enthalpy thresholds (40 / 55%).
 */
export function classifyEfficiency(value, isHumidityActive = false) {
    if (value === null || value === undefined || Number.isNaN(value)) {
        return { level: 'none', lowMax: isHumidityActive ? 40 : 50, goodMin: isHumidityActive ? 55 : 67 };
    }
    const lowMax = isHumidityActive ? 40 : 50;
    const goodMin = isHumidityActive ? 55 : 67;
    if (value < lowMax) return { level: 'low', lowMax, goodMin };
    if (value < goodMin) return { level: 'warn', lowMax, goodMin };
    return { level: 'good', lowMax, goodMin };
}

