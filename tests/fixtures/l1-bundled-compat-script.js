// Minimal, distributable L1 compatibility fixture. The calls below exercise
// the host protocol patterns used by bundled lodash, jQuery, and MVU cards.
const score = _.get({ stat_data: { score: 1 } }, 'stat_data.score');
const variables = getAllVariables();
waitGlobalInitialized('Mvu');
eventOn(Mvu.events.VARIABLE_INITIALIZED, () => variables);
eventOn(Mvu.events.VARIABLE_UPDATE_ENDED, () => score);
$(errorCatched(init));
