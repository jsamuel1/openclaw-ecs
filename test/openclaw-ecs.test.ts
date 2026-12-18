import * as cdk from 'aws-cdk-lib';
import { aws_elasticloadbalancingv2 as elbv2 } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import * as OpenclawEcs from '../lib/openclaw-ecs-stack';

const PQ_SSL_POLICY = 'ELBSecurityPolicy-TLS13-1-2-PQ-2025-09';

function synthTemplate(): Template {
  const app = new cdk.App();
  const stack = new OpenclawEcs.OpenclawEcsStack(app, 'TestStack', {
    // Dummy env so Vpc.fromLookup falls back to its synthetic test VPC
    // instead of requiring real account context.
    env: { account: '123456789012', region: 'us-east-1' },
    vpcName: 'test-vpc',
    ecsClusterName: 'test-cluster',
  });
  return Template.fromStack(stack);
}

test('ECS cluster and service are created', () => {
  const template = synthTemplate();
  template.resourceCountIs('AWS::ECS::Cluster', 1);
  template.resourceCountIs('AWS::ECS::Service', 1);
});

test('gateway security group only allows RFC1918 ranges', () => {
  const template = synthTemplate();
  const sgs = template.findResources('AWS::EC2::SecurityGroup');
  const openclawSg = Object.values(sgs).find(
    (sg) => sg.Properties?.GroupDescription === 'OpenClaw Gateway security group'
  );
  expect(openclawSg).toBeDefined();
  const ingress: Array<{ CidrIp?: string }> =
    openclawSg!.Properties.SecurityGroupIngress;
  expect(ingress.length).toBeGreaterThan(0);
  for (const rule of ingress) {
    expect(['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16']).toContain(
      rule.CidrIp
    );
  }
});

test('stack creates no load balancers (service is internal-only)', () => {
  // The OpenClaw gateway is deliberately not fronted by any load balancer:
  // it is reachable only on port 18789 from RFC1918 ranges. If this test
  // fails because a load balancer was added, the PQ TLS policy test below
  // becomes load-bearing - keep both up to date.
  const template = synthTemplate();
  template.resourceCountIs('AWS::ElasticLoadBalancingV2::LoadBalancer', 0);
  template.resourceCountIs('AWS::ElasticLoadBalancingV2::Listener', 0);
});

test('every HTTPS (443) listener uses the post-quantum TLS 1.2+ policy', () => {
  // Guard rail: if an ALB/NLB HTTPS listener is ever added to this stack,
  // it must use the TLS 1.3/1.2 post-quantum hybrid policy
  // (X25519MLKEM768 key exchange, TLS 1.2 floor) - never the legacy
  // ELBSecurityPolicy-2016-08 default that still allows TLS 1.0/1.1.
  expect(elbv2.SslPolicy.TLS13_12_PQ).toBe(PQ_SSL_POLICY);

  const template = synthTemplate();
  const listeners = template.findResources(
    'AWS::ElasticLoadBalancingV2::Listener'
  );
  for (const [id, listener] of Object.entries(listeners)) {
    if (listener.Properties?.Port === 443) {
      expect({ id, sslPolicy: listener.Properties.SslPolicy }).toEqual({
        id,
        sslPolicy: PQ_SSL_POLICY,
      });
    }
  }
});
