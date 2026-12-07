# StoryLine Obsidian Plugin Frequently Asked Questions

## Overview

- A collection point of questions from message board that were addressed in releases or usability. Answers will later reference relevant documentation.

## Questions

### How to hide fields in codex that are not necessary for writing style or story?

You can declutter your character, location, and codex editor by hiding built-in fields you don't use. Every built-in field has a small _eye icon_ that apears when you hover over the field label.

Options:

- **Hide a field**. Hover over any field label and click the eye-off (👁‍🗨) icon. The field disappears from the form.
- **Show hidden fields**. A "Show N hidden fields" link appears at the bottom of each category section. Click it to expand the hidden fields in a dimmed container.
- **Unhide a field**. Inside the hidden-fields container, hover over the field label and click the eye icon to restore it permanently.

Hidden fields are grouped per view: character, location, or the codex category ID (e.g., items, creatures). Hiding a field in one category does not affect other categories.

Your data is never deleted, hiding a field only affects the UI. The value remains safely stored in your frontmatter and will reappear if you unhide the field later.

### How to _Find/Find-Replace_ in the manuscript, no option available?

While you can edit the manscript, do any bulk search and replace in Obsidian itself or outside of StoryLine. Be mindful of bulk changes that will modify YAML front matter.

Best practice is to use the StoryLine Navigator to edit individual scenes, then use Manuscript to review before Export.

If you find yourself with many changes in the Manuscript you aren't ready to Export. Returning to individual scenes gives you more control.

Bulk search and replace across many files introduces the potiential for errors. Do at your own risk. The search bar in Manuscript is for finding scenes with in the manuscript displayed.

## How to Import existing notes into StoryLine? I have single page reports in Microsoft Word or Markdown that represent multiple parts, chapters, and sections.

If you have a long form note, such as an export from another writing tool. Or a Pandoc formatted story. Then create a new scene to paste the contents of that story. 

This avoids conflicting or unnecessary front matter.

The scene can be split at each subheading desired to make new scenes. Meanwhile, your entire writing from the initial is still available for reference.

Once you are confortable that the original note is in a scene, you can delete it. Managing in StoryLine scene broken out by chapter or part, gives you flexiblity to organize.

Don't think of it as conversion. As the author, you are making decisions about what to include and exclude from your book. Copy over what you need, split it into scenes, then organize those scenes.

This gives you more control.

> If you are migrating from Scrivener, use the *Settings --> Community plugins --> StoryLine --> Export & Import --> Import* function.

### How to Use StoryLine to Connect Characters and Events and Locations? I'm working on a tabletop role-playing game (TTRPG) which has significant world building.


StoryLine already supports exactly this kind of deep nesting. Locations have unlimited parent/child hierarchy, so your galaxy structure works out of the box.


StoryLine has two related concepts:

- Worlds. top-level containers (globe icon). Think of these as your biggest grouping.
- Locations. specific places that can belong to a world and/or have a parent location. 


Locations can nest as deep as you want.


For your galaxy, I'd structure it like this:

- Create a World called something like "The Galaxy" (or your galaxy's name). This is your top-level container.
- Create a Location for each galactic ring. set its World to "The Galaxy".
- Create a Location for each star system. set its Parent to the galactic ring it belongs to.
- Create a Location for each planet. set its Parent to the star system.
- Create a Location for each surface location (city, dungeon, space station, etc.). set its Parent to the planet.


The hierarchy renders as a collapsible tree in the Locations view, so you can drill down: Galaxy → Ring → Star System → Planet → City → Tavern.

**Where to set World and Parent**

Open any location in the Locations view (via the Codex hub) and scroll to the Hierarchy section. there are dropdowns for World and Parent. 

The Parent dropdown shows the full ancestry (e.g. The Galaxy > Outer Ring > Sol System > Earth) so you can distinguish identically-named places at different levels.

**Tips for a TTRPG-scale project**

- **Worlds aren't required.** if you'd rather not use a World at all, you can just chain locations with Parent links. But a World gives you a nice collapsible root node and a world-level profile (geography, politics, etc.) that's handy for galaxy-level lore.

- **Nicknames/Aliases.** both worlds and locations support a nickname field. Useful if your players know a place by a colloquial name ("The Core", "The Rim", "Old Earth").

- **Custom location types.** under *Settings → Custom Location Types* you can add types like Galactic Ring, Star System, Planet, Moon, Space Station so the Type field reflects your setting instead of the default fantasy-oriented list (City, Town, Wilderness…).

- **Scenes & characters.** you can tag scenes with locations and characters, so when your party visits a planet, you link the scene to that planet location and it shows up in the Stats view's location frequency chart and the Plot Grid.


### Why isn't this documentation in a StoryLine Manuscript?

These documents are in the very early note-taking stage. They are a collection of questions, migration, and publishing tips. StoryLine is meant to be easy to use, so many pages of documentation may not be required.

### Does anyone have a video that walks you through actually starting a book?


If you are starting from scratch, start with scenes. They represent parts and chapters of your book. The idea of your book unfolds in the storyboard.

Scenes are your building blocks. 

If you've already been writing, organize notes into an outline while building scenes -- cut-and-paste in your existing materials.

the Kanban view gives you more detailed structure. Clicking on a card lets you enter meta data, including a synompsis, linking between scenes, and characters included.

Think of the Kanban as a way to organize index cards that represent chapters.  The acts are like those in a play. 

I'm working on guides around Migrating to StoryLine. The how is like writing any other book, except StoryLine brings it into one place.

