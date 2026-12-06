const {test} = require('node:test');
const assert = require('node:assert/strict');

test('a saved role profile is applied only for the matching writer and eligible score', async () => {
    const {checkedProjectStyleProfile,judgeProjectStyleTrial} =
        await import('../../src/engine/projectStyleTrial.js');
    const profile={version:1,id:'a'.repeat(64),writerVersion:'v1',
        profile:{schema:'style-fit/1',roles:{tableBody:{spacing:-6}}}};
    assert.equal(checkedProjectStyleProfile(profile,'v0'),null);
    assert.equal(checkedProjectStyleProfile({...profile,profile:{...profile.profile,page:{width:600}}},'v1'),null);
    assert.equal(checkedProjectStyleProfile(profile,'v1').profile.roles.tableBody.spacing,-6);
    const score=(score,position=.5,pageCount=29)=>({schema:'hwpx-harness-reproduction-scorecard/1',sourceSha256:'document',
        pages:[101],total:score,preservation:{status:'passed'},critical:{},metrics:{
            position:{quality:position},characters:{quality:score/100},pagination:{quality:.7,pageCount}}});
    assert.equal(judgeProjectStyleTrial(score(80),score(79),29).reason,'profileDefaultRetained');
    assert.equal(judgeProjectStyleTrial(score(80),score(81,.49),29).reason,'profileDefaultRetained');
    assert.equal(judgeProjectStyleTrial(score(80),score(81,.5,30),29).reason,'profilePagination');
    assert.equal(judgeProjectStyleTrial(score(80),score(81),29).eligible,true);
});
