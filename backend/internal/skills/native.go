package skills

import (
	"context"
	"slices"
)

type nativeSkillsKey struct{}

type NativeSkills struct {
	All   bool
	Owned []Skill
}

func WithNativeSkills(ctx context.Context, native NativeSkills) context.Context {
	return context.WithValue(ctx, nativeSkillsKey{}, native)
}

func PromptForContext(ctx context.Context, cwd string, load func(string) (Catalog, error)) (string, error) {
	native, _ := ctx.Value(nativeSkillsKey{}).(NativeSkills)
	if native.All {
		return "", nil
	}
	c, err := load(cwd)
	if err != nil {
		return "", err
	}
	if len(native.Owned) > 0 {
		c.Skills = slices.DeleteFunc(c.Skills, func(skill Skill) bool {
			return slices.ContainsFunc(native.Owned, func(owned Skill) bool {
				return skill.Name == owned.Name && skill.Path == owned.Path
			})
		})
	}
	return c.Prompt(), nil
}
