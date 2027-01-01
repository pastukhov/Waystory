const directions={
 plan:'Give each topic one supported idea in its summary. Name a specific detail, action or change in the title. Promise a cause only if the cited spans explain it. Choose distinct angles that work in any order. Do not split one fact into several topics.'
};

export function guideDirection(mode){
 return directions[mode];
}
