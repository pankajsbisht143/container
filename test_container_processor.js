const ContainerEventProcessor = require("./container_processor");

const inputArray = require("./input");

const processor = new ContainerEventProcessor();

const output = processor.process(inputArray);

console.log(JSON.stringify(output, null, 2));





