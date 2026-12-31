import type { RobotPolicy } from "./policy.ts";

/** Bounded deterministic sample policy used by the policy playback lab and batch example. */
export const ARM_POSE_POLICY: RobotPolicy = {
  format: "cirkitra-policy-v1",
  name: "arm-pose-bias",
  observation: { joints: ["waist", "shoulder", "elbow"], includeVelocity: false },
  layers: [
    {
      weights: [
        [0.1, 0, 0],
        [0, 0.1, 0],
        [0, 0, 0.1],
        [0.05, -0.05, 0.05],
      ],
      bias: [0, 0, 0, 0],
      activation: "tanh",
    },
    {
      weights: [
        [0, 0, 0, 0],
        [0, 0, 0, 0],
        [0, 0, 0, 0],
      ],
      bias: [0.6, -0.4, 0.5],
      activation: "linear",
    },
  ],
  output: {
    joints: ["waist", "shoulder", "elbow"],
    scale: [30, 25, 20],
    offset: [0, 0, 0],
    clamp: [-1, 1],
  },
};
