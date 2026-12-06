import {compare} from './reproductionScorecard.js';
import {validateStyleFitProfile} from './styleFitProfile.js';

export function checkedProjectStyleProfile(value,writerVersion){
    if(value?.version!==1||value.writerVersion!==writerVersion||!/^[a-f0-9]{64}$/.test(value.id??'')||
        !value.profile?.roles||!Object.keys(value.profile.roles).length||value.profile.page)return null;
    try{return {...value,profile:validateStyleFitProfile(value.profile)};}
    catch{return null;}
}

export function judgeProjectStyleTrial(defaultScore,trialScore,expectedPages){
    if(!trialScore)return {eligible:false,reason:'profileCandidateUnavailable'};
    const comparison=compare(defaultScore,trialScore);
    const positionOkay=!(trialScore.metrics.position?.quality<defaultScore.metrics.position?.quality);
    if(trialScore.metrics.pagination?.pageCount!==expectedPages)
        return {eligible:false,reason:'profilePagination',comparison};
    const eligible=comparison.verdict==='better'&&trialScore.total>defaultScore.total&&positionOkay;
    return {eligible,reason:eligible?'profileImproved':'profileDefaultRetained',comparison};
}
